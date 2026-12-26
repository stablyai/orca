import { config, mailboxServer } from './server.js'
import { dataFile, Store } from './store.js'
import { Fault } from './protocol.js'

try {
  const options = config()
  const app = mailboxServer(new Store(dataFile()), options)
  let closing = false
  function close() {
    if (!closing) {
      closing = true
      void app.close()
    }
  }
  process.once('SIGINT', close)
  process.once('SIGTERM', close)
  app.server.once('error', () => {
    console.error('Mailbox listen failed')
    process.exitCode = 1
    close()
  })
  app.server.listen(options.port, options.host, () => console.log('Mailbox listening on loopback'))
} catch (error) {
  console.error(
    'Mailbox startup failed',
    error instanceof Fault ? error.message : 'check private volume and configuration'
  )
  process.exitCode = 1
}
