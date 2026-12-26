// Runs one cloud chat: Orca speaks ACP to it, and it runs the vendor's own CLI for every message.
import { createInterface } from 'node:readline'
import { mkdirSync } from 'node:fs'
import { applyClaudeEnvPatch } from '../../claude-accounts/runtime-auth/environment'
import { startClaudeCloudTurn } from '../claude/claude-cloud-turn'
import { startCodexCloudTurn } from '../codex/codex-cloud-turn'
import { CloudChatAcpServer } from './cloud-chat-acp-server'
import { CloudChatThreadStore } from './cloud-chat-thread-store'
import { cloudChatBridgeArgs } from './cloud-chat-bridge-args'

const { agent, stateDirectory, command, prefixArgs } = cloudChatBridgeArgs.read(
  process.argv.slice(2)
)
const env = { ...process.env }
// Orca's own interpreter switch; the vendor's CLI may be an Electron or Node program itself.
delete env.ELECTRON_RUN_AS_NODE
if (agent === 'claude-cloud') {
  // Claude's cloud needs the claude.ai sign-in, and a key would bill the reads to the API.
  applyClaudeEnvPatch(env, {}, { stripAuthEnv: true })
}

const program = { command, prefixArgs, cwd: process.cwd(), env }
mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })

const server = new CloudChatAcpServer({
  startTurn:
    agent === 'claude-cloud'
      ? // Reads run away from the workspace, whose settings and instructions they must not load.
        startClaudeCloudTurn({ ...program, readerCwd: stateDirectory })
      : startCodexCloudTurn(program),
  threads: new CloudChatThreadStore(stateDirectory),
  send: (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
})

let closing = false
function close(): void {
  if (!closing) {
    closing = true
    void server.shutdown().finally(() => process.exit(0))
  }
}

process.stdout.on('error', close)
process.on('SIGTERM', close)
process.on('SIGINT', close)
const lines = createInterface({ input: process.stdin })
lines.on('line', (line) => void server.receive(line))
lines.on('close', close)
