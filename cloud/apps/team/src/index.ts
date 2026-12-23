import { serve } from '@hono/node-server'
import { Pool } from 'pg'
import { desktop, internal } from './api.js'
import { initialize, transaction } from './db.js'
import { sweep } from './jobs.js'

const { TEAM_DATABASE_URL, TEAM_MEMBERS } = process.env
if (!TEAM_DATABASE_URL || !TEAM_MEMBERS) throw new Error('Set TEAM_DATABASE_URL and TEAM_MEMBERS')
const pool = new Pool({ connectionString: TEAM_DATABASE_URL, statement_timeout: 15000 })
await initialize(pool, JSON.parse(TEAM_MEMBERS))
const clients = serve({
  hostname: process.env.TEAM_BIND ?? '127.0.0.1',
  port: 8787,
  fetch: desktop(pool).fetch
})
const runner = serve({ hostname: '127.0.0.1', port: 8788, fetch: internal(pool).fetch })
const timer = setInterval(
  () => void transaction(pool, sweep).catch(() => console.warn('Team maintenance failed')),
  5000
)
function stop() {
  clearInterval(timer)
  const closed = [clients, runner].map(
    (server) => new Promise<void>((done) => server.close(() => done()))
  )
  void Promise.all(closed).then(() => pool.end())
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
