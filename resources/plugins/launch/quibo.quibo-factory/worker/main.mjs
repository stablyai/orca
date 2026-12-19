import { createPhaseMapper, COLUMN_IDS } from './phase-columns.mjs'
import { createStatusRules, toTicketCard } from './ticket-card.mjs'
import { createPgReader, PgReaderError } from './quibo-core.mjs'
import { registerWorkerHandlers } from './workers.mjs'

const TICKET_LIMIT = 500

class MissingDsnError extends Error {}

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  /** @param {string} envFile */
  function dsnRefs(envFile) {
    return envFile
      ? ['DATABASE_URL', 'LH_FACTORY_DB'].map((key) => ({ envFile, key }))
      : [{ keychain: { service: 'quibo-factory-dsn' } }]
  }

  async function openReader(envFile) {
    let missing
    for (const dsn of dsnRefs(envFile)) {
      try {
        return await createPgReader({ dsn })
      } catch (error) {
        // A missing DSN names only its source, never a value.
        if (!String(error?.message).startsWith('No Postgres DSN')) {
          throw error
        }
        missing = new MissingDsnError(error.message)
      }
    }
    throw missing
  }

  async function readTickets(envFile) {
    const reader = await openReader(envFile)
    try {
      return await reader.tickets(TICKET_LIMIT)
    } finally {
      await reader.close()
    }
  }

  async function setting(key, fallback = '') {
    return String((await orca.settings.get(key)) ?? '').trim() || fallback
  }

  registerWorkerHandlers(orca)

  orca.panels.handle('tickets', async () => {
    const column = createPhaseMapper(await setting('phaseColumns'))
    const envFile = await setting('envFile')
    const canaryPattern = await setting('canaryPattern')
    const rules = createStatusRules({
      waiters: await setting('needsHumanWaiters', 'human'),
      canaryPattern
    })
    const statusLabels = {
      needsHuman: await setting('needsHumanLabel', 'Needs human'),
      canary: canaryPattern ? await setting('canaryLabel', 'Canary') : null
    }
    try {
      const rows = await readTickets(envFile)
      const columns = Object.fromEntries(COLUMN_IDS.map((id) => [id, []]))
      const unmapped = []
      for (const row of rows) {
        const target = column(row.phase)
        ;(target ? columns[target] : unmapped).push(toTicketCard(row, rules))
      }
      return { columns, unmapped, error: null, statusLabels }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe = error instanceof PgReaderError || error instanceof MissingDsnError
      const message = safe ? error.message : 'Cannot connect to the factory database'
      return { columns: null, unmapped: [], error: message }
    }
  })
}
