import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadConfig } from './config.js'

const SHUTDOWN_GRACE_MS = 9_000

const config = loadConfig()
const app = createApp(config)

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`[relay-fence-broker] listening on port ${info.port}`)
})

let stopping = false
const shutdown = (): void => {
  if (stopping) {
    return
  }
  stopping = true
  // Keep the unref'd deadline active so orphaned child mutations cannot hang shutdown after server.close().
  const deadline = setTimeout(() => process.exit(1), SHUTDOWN_GRACE_MS)
  deadline.unref()
  server.close((error) => {
    if (error) {
      console.error('[relay-fence-broker] shutdown failed', error)
      process.exitCode = 1
    }
  })
}

process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
