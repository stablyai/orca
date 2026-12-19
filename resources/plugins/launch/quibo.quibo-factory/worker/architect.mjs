import { PgReaderError } from './quibo-core.mjs'
import { MissingDsnError, openReader } from './reader.mjs'

const ROLE = 'architect'
// The panel polls every 2s; the database is asked far less often.
const REFRESH_MS = 10_000

export function findArchitect(agents) {
  const named = new RegExp(`^${ROLE}(-|$)`)
  return agents.find((agent) => agent.alive && named.test(agent.name ?? '')) ?? null
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function createArchitectInbox(orca) {
  let stats = { queued: null, lastWakeAt: null, error: null }
  let source = null
  let readAt = 0
  let reading = false

  async function refresh(envFile) {
    reading = true
    try {
      const reader = await openReader(envFile)
      try {
        const rows = await reader.messages({ recipient: ROLE, limit: 1000 })
        const reads = rows.map((row) => Date.parse(row.read_at) || 0)
        stats = {
          queued: rows.filter((row) => !row.read_at).length,
          lastWakeAt: Math.max(0, ...reads) || null,
          error: null
        }
      } finally {
        await reader.close()
      }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe = error instanceof PgReaderError || error instanceof MissingDsnError
      const message = safe ? error.message : 'Cannot connect to the database'
      stats = { queued: null, lastWakeAt: null, error: message }
    } finally {
      readAt = Date.now()
      reading = false
    }
  }

  // Never awaits the query, so a slow database does not hold back the worker list.
  return async () => {
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    if (!reading && (envFile !== source || Date.now() - readAt >= REFRESH_MS)) {
      source = envFile
      void refresh(envFile)
    }
    return stats
  }
}
