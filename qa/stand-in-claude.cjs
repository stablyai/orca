// Compiled to claude.exe: a stand-in for the Claude CLI, not the real one.
const p = require('node:path'); const dir = p.dirname(process.execPath)
const log = p.join(dir, 'claude-stand-in.jsonl'), own = process.argv.slice(2)
if (process.env.QA_TTY_AGENT === '1' && process.stdin.isTTY && !own.some((a) => /^(-v|--version|-p|--print)$/.test(a))) require('./stand-in-tty.cjs')(log, own)
else { process.argv.splice(2, 0, log); require('./stand-in-agent.cjs') }
