import { createPhaseMapper, COLUMN_IDS } from './phase-columns.mjs'
import { createPgReader, PgReaderError } from './quibo-core.mjs'

const TICKET_LIMIT = 500

/** @type {import('orca/worker').Activate} */
export default async function activate(orca) {
  /** @param {string} envFile */
  async function readTickets(envFile) {
    // One reader per load: loads are user-driven, and a changed DSN applies at once.
    const reader = await createPgReader({ envFile: envFile || undefined })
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
      for (const { id, title, phase } of rows) {
        const card = { id, title: title ?? '', phase: phase ?? '' }
        const target = column(phase)
        ;(target ? columns[target] : unmapped).push(card)
      }
      return { columns, unmapped, error: null }
    } catch (error) {
      // Other errors may quote the connection string.
      const message =
        error instanceof PgReaderError ? error.message : 'Cannot connect to the factory database'
      return { columns: null, unmapped: [], error: message }
    }
  })
}
