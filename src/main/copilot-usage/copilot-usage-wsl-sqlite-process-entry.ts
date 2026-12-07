// Forked so a stalled WSL UNC SQLite open cannot block the shared usage scan worker.
import type {
  CopilotWslSqliteProcessRequest,
  CopilotWslSqliteProcessResponse
} from './copilot-usage-wsl-sqlite-protocol'
import { readCopilotSessionStoreParsedEventsFromDatabase } from './copilot-usage-wsl-sqlite-session-read'

function respond(response: CopilotWslSqliteProcessResponse): void {
  try {
    process.send?.(response, () => {})
  } catch {
    // Parent teardown closed the IPC channel.
  }
}

process.on('message', (request: CopilotWslSqliteProcessRequest) => {
  try {
    const events = readCopilotSessionStoreParsedEventsFromDatabase(request.dbPath)
    respond({ id: request.id, ok: true, events })
  } catch (error) {
    respond({
      id: request.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
})

process.on('disconnect', () => process.exit(0))
