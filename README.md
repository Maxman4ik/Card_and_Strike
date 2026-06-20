# Card Duel — 1v1 Real-Time Card Game

## Setup

```bash
npm install
npm start
```

Server runs on **http://localhost:3000**

## How to play

1. Player 1 opens the game → **Create Lobby** → shares the 6-letter code
2. Player 2 opens the game → enters code → **Join Lobby**
3. Both click **Ready**
4. Match begins!

## Rules

- 10 rounds per match
- Both players pick a card simultaneously
- Higher card wins the round (2 beats Joker!)
- Most rounds won = match winner
- Ties go to overtime (3 cards → 2 cards → 1 card → 1 card forever)
- 20 second timer per round — time out = random card played

## Tech

- `server.js` — Node.js + WebSocket server (game logic lives here)
- `index.html` — Full frontend (HTML + CSS + JS in one file)
