import { createPhaseMapper, COLUMN_IDS } from './phase-columns.mjs'
import { toTicketCard } from './ticket-card.mjs'
import { createPgReader, PgReaderError } from './quibo-core.mjs'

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

  orca.panels.handle('tickets', async () => {
    const column = createPhaseMapper(String((await orca.settings.get('phaseColumns')) ?? ''))
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    try {
      const rows = await readTickets(envFile)
      const columns = Object.fromEntries(COLUMN_IDS.map((id) => [id, []]))
      const unmapped = []
      for (const row of rows) {
        const target = column(row.phase)
        ;(target ? columns[target] : unmapped).push(toTicketCard(row))
      }
      return { columns, unmapped, error: null }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe = error instanceof PgReaderError || error instanceof MissingDsnError
      const message = safe ? error.message : 'Cannot connect to the factory database'
      return { columns: null, unmapped: [], error: message }
    }
  })
}
