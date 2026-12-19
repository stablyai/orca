import { isFixtureMode, PgReaderError } from './quibo-core.mjs'
import { MissingDsnError, openReader } from './reader.mjs'

const ROLE = 'architect'
// The panel polls every 2s; the database is asked far less often.
const REFRESH_MS = 10_000

export function findArchitect(agents) {
  const named = new RegExp(`^${ROLE}(-|$)`)
  return agents.find((agent) => agent.alive && named.test(agent.name ?? '')) ?? null
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function createArchitectInbox(orca, selectedProject) {
  let stats = { queued: null, lastWakeAt: null, error: null }
  let source = null
  let readAt = 0
  let reading = false

  async function refresh(envFile, key) {
    let next
    reading = true
    try {
      const reader = await openReader(envFile, isFixtureMode())
      try {
        const rows = await reader.messages({ recipient: ROLE, limit: 1000 })
        const reads = rows.map((row) => Date.parse(row.read_at) || 0)
        next = {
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
      next = { queued: null, lastWakeAt: null, error: message }
    } finally {
      // A read that outlived a project switch belongs to the previous database.
      if (key === source) {
        stats = next
        readAt = Date.now()
      }
      reading = false
    }
  }

  // Never awaits the query, so a slow database does not hold back the worker list.
  return async () => {
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    const key = `${await selectedProject()}\n${envFile}`
    if (key !== source) {
      source = key
      readAt = 0
      stats = { queued: null, lastWakeAt: null, error: null }
    }
    if (!reading && Date.now() - readAt >= REFRESH_MS) {
      void refresh(envFile, key)
    }
    return stats
  }
}
