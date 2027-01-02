// Runs one cloud chat: Orca speaks ACP to it, and it runs the vendor's own CLI for every message.
import { createInterface } from 'node:readline'
import { mkdirSync } from 'node:fs'
import { CloudChatAcpServer } from './cloud-chat-acp-server'
import { CloudChatThreadStore } from './cloud-chat-thread-store'
import { cloudChatBridgeArgs } from './cloud-chat-bridge-args'
import { CLOUD_CHAT_VENDORS } from './cloud-chat-bridge-vendors'

const { agent, stateDirectory, command, prefixArgs } = cloudChatBridgeArgs.read(
  process.argv.slice(2)
)
const env = { ...process.env }
// Orca's own interpreter switch; the vendor's CLI may be an Electron or Node program itself.
delete env.ELECTRON_RUN_AS_NODE
mkdirSync(stateDirectory, { recursive: true, mode: 0o700 })

const server = new CloudChatAcpServer({
  startTurn: CLOUD_CHAT_VENDORS[agent](
    { command, prefixArgs, cwd: process.cwd(), env },
    stateDirectory
  ),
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
