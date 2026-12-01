import { parentPort, workerData } from 'node:worker_threads'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'

export type ClaudeSelectionWorkerData = {
  sessionId: string
  hostTools: readonly string[]
}

export type ClaudeSelectedMessage = {
  uuid: string
  queued?: true
}

export type ClaudeSelectionResult = {
  selected: ClaudeSelectedMessage[]
  normalized: [number, Record<string, unknown>][]
}

if (!parentPort) {
  throw new Error('Claude history selection requires a worker port')
}

const port = parentPort
const request: ClaudeSelectionWorkerData = workerData

void select(request).then(
  (result) => {
    port.postMessage({ ok: true as const, result })
    port.close()
  },
  (error: unknown) => {
    port.postMessage({
      ok: false as const,
      message: error instanceof Error ? error.message : String(error)
    })
    port.close()
  }
)

async function select({
  sessionId,
  hostTools
}: ClaudeSelectionWorkerData): Promise<ClaudeSelectionResult> {
  const { getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
  // With CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP=1, Node reports ERR_FS_FILE_TOO_LARGE at 2 GiB or more.
  const messages = await getSessionMessages(sessionId, { includeSystemMessages: true })
  const tools = new Set(hostTools)
  const selected: ClaudeSelectedMessage[] = []
  const normalized: [number, Record<string, unknown>][] = []
  for (let rank = 0; rank < messages.length; rank++) {
    const row = messages[rank]!
    const flags = asRecord(row)
    const queued = flags?.isQueuedCommand === true
    selected.push(queued ? { uuid: row.uuid, queued: true } : { uuid: row.uuid })
    const voice = asRecord(flags?.origin)?.kind === 'voice-call'
    if (tools.has(row.uuid) || voice || queued) {
      normalized.push([
        rank,
        {
          type: row.type,
          message: row.message,
          ...(flags?.timestamp === undefined ? {} : { timestamp: flags.timestamp }),
          ...(flags?.origin === undefined ? {} : { origin: flags.origin })
        }
      ])
    }
  }
  return { selected, normalized }
}
