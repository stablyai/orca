import { readFileSync } from 'node:fs'
for (const p of process.argv.slice(2)) { const f = readFileSync(p); const i = f.lastIndexOf('BUNAOT01'); console.log((f.readUInt32LE(i+76)/1e6).toFixed(2), 'hot MB of', (Number(f.readBigUInt64LE(i+64))/1e6).toFixed(2), 'code; file', (f.length/1e6).toFixed(1), p.split('/').slice(-2).join('/')) }
