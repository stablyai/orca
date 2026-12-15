import { DaemonServer } from '../../daemon/server/daemon-server'
import { createPtySubprocess } from '../../daemon/pty-subprocess/pty-subprocess'

const [socketPath, tokenPath, pidPath, launchNonce] = process.argv.slice(2)
const server = new DaemonServer({
  socketPath,
  tokenPath,
  pidPath,
  launchNonce,
  spawnSubprocess: createPtySubprocess,
  onIdleShutdown: () => process.exit()
})
process.on('disconnect', () => process.exit())
void server.start().then(() => process.send?.('ready'))
