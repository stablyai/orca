import { createPhaseMapper } from './phase-columns.mjs'
import { MissingDsnError, openReader } from './reader.mjs'
import { isFixtureMode, PgReaderError } from './quibo-core.mjs'
import { closeStale, findStaleSessions, sessionTicketIds } from './quibo-herdr.mjs'

const REFRESH_MS = 60_000

/** @param {import('orca/worker').OrcaWorker} orca */
export function createOrphanReaper(orca, selectedProject) {
  let source = null
  let tickets = []
  let readAt = 0
  let reading = false

  const setting = async (key) => String((await orca.settings.get(key)) ?? '').trim()

  async function rules() {
    const column = createPhaseMapper(await setting('phaseColumns'))
    return { isClosed: (phase) => column(phase) === 'done' }
  }

  async function ticketStates(ids) {
    try {
      const reader = await openReader(await setting('envFile'), isFixtureMode())
      try {
        return await reader.ticketStates(ids)
      } finally {
        await reader.close()
      }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe = error instanceof PgReaderError || error instanceof MissingDsnError
      throw new Error(safe ? error.message : 'Cannot connect to the database')
    }
  }

  async function refresh(ids, key) {
    reading = true
    let next = []
    try {
      next = await ticketStates(ids)
    } catch {
      // Nothing is suggested without the tickets; the Architect card names the database problem.
    }
    // A read that outlived a project switch belongs to the previous database.
    if (key === source) {
      tickets = next
      readAt = Date.now()
    }
    reading = false
  }

  return {
    // Never awaits the query, so a slow database does not hold back the worker list.
    async suggest(agents) {
      const ids = sessionTicketIds(agents)
      const key = [await selectedProject(), await setting('envFile'), ...ids].join('\n')
      if (key !== source) {
        source = key
        tickets = []
        readAt = 0
      }
      if (ids.length > 0 && !reading && Date.now() - readAt >= REFRESH_MS) {
        void refresh(ids, key)
      }
      return findStaleSessions(agents, tickets, await rules())
    },
    async close(host, targets) {
      return closeStale(host, targets, { ...(await rules()), tickets: ticketStates })
    }
  }
}
