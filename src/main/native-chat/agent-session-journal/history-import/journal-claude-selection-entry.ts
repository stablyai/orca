import { parentPort, workerData } from 'node:worker_threads'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import {
  projectClaudeImportTailFirst,
  type ClaudeRecordLocation
} from './journal-claude-import-projection'

export type ClaudeSelectionWorkerData = {
  sessionId: string
  snapshotPath: string
  hostTools: readonly string[]
  positions: Map<string, ClaudeRecordLocation>
  queuedPositions: Map<string, ClaudeRecordLocation>
  parentByUuid: Map<string, string>
  stopHookUuids: Set<string>
}

export type ClaudeSelectedMessage = {
  uuid: string
  queued?: true
}

if (!parentPort) {
  throw new Error('Claude history selection requires a worker port')
}

const port = parentPort
const request: ClaudeSelectionWorkerData = workerData

void selectAndProject(request).then(
  (encodedItems) => {
    port.postMessage({ ok: true as const, encodedItems })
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

async function selectAndProject({
  sessionId,
  snapshotPath,
  hostTools,
  positions,
  queuedPositions,
  parentByUuid,
  stopHookUuids
}: ClaudeSelectionWorkerData): Promise<Uint8Array> {
  const { getSessionMessages } = await import('@anthropic-ai/claude-agent-sdk')
  // With CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP=1, Node reports ERR_FS_FILE_TOO_LARGE at 2 GiB or more.
  const messages = await getSessionMessages(sessionId, { includeSystemMessages: true })
  if (messages.length === 0) {
    throw new Error('The saved conversation could not be read.')
  }
  const tools = new Set(hostTools)
  const selected: ClaudeSelectedMessage[] = []
  const locations: ClaudeRecordLocation[] = []
  const sdkMessages: ((typeof messages)[number] | undefined)[] = []
  const hasStopHooks = stopHookUuids.size > 0
  const allSelectedUuids = hasStopHooks ? new Set(messages.map((row) => row.uuid)) : undefined
  const seenSelected = hasStopHooks ? new Set<string>() : undefined
  const emittedStopHooks = hasStopHooks ? new Set<string>() : undefined
  for (const row of messages) {
    const queued = asRecord(row)?.isQueuedCommand === true
    const entry: ClaudeSelectedMessage = queued
      ? { uuid: row.uuid, queued: true }
      : { uuid: row.uuid }
    const location =
      positions.get(entry.uuid) ?? (entry.queued ? queuedPositions.get(entry.uuid) : undefined)
    if (!location) {
      throw new Error('The saved conversation has an unreadable selected message.')
    }
    if (seenSelected && emittedStopHooks && allSelectedUuids) {
      const chain: string[] = []
      const visited = new Set<string>([row.uuid])
      let cur = parentByUuid.get(row.uuid)
      while (cur !== undefined && !seenSelected.has(cur) && !visited.has(cur)) {
        visited.add(cur)
        if (stopHookUuids.has(cur) && !emittedStopHooks.has(cur) && !allSelectedUuids.has(cur)) {
          chain.push(cur)
        }
        cur = parentByUuid.get(cur)
      }
      for (let index = chain.length - 1; index >= 0; index--) {
        const uuid = chain[index]!
        const stopHookLocation = positions.get(uuid)
        if (stopHookLocation) {
          emittedStopHooks.add(uuid)
          selected.push({ uuid })
          locations.push(stopHookLocation)
          sdkMessages.push(undefined)
        }
      }
      seenSelected.add(row.uuid)
    }
    selected.push(entry)
    locations.push(location)
    sdkMessages.push(row)
  }
  // Apply the 16 MiB window inside the worker so discarded normalized bodies never cross IPC.
  const items = await projectClaudeImportTailFirst(
    snapshotPath,
    sessionId,
    selected,
    locations,
    (rank) => {
      const row = sdkMessages[rank]
      if (!row) {
        return undefined
      }
      const flags = asRecord(row)
      const voice = asRecord(flags?.origin)?.kind === 'voice-call'
      if (tools.has(row.uuid) || voice || selected[rank]?.queued) {
        return {
          type: row.type,
          message: row.message,
          ...(flags?.timestamp === undefined ? {} : { timestamp: flags.timestamp }),
          ...(flags?.origin === undefined ? {} : { origin: flags.origin })
        }
      }
      return undefined
    }
  )
  if (items.length === 0) {
    throw new Error('The saved conversation could not be read.')
  }
  return Buffer.from(JSON.stringify(items), 'utf8')
}
