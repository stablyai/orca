// Compiled to claude.exe: a stand-in for the Claude CLI, not the real one.
const p = require('node:path'); const dir = p.dirname(process.execPath)
process.argv.splice(2, 0, p.join(dir, 'claude-stand-in.jsonl'))
require('./stand-in-agent.cjs')
