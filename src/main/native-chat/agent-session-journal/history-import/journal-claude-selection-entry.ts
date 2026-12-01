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
  preservedMetaUuids: Set<string>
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
  preservedMetaUuids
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
  const hasPreservedMeta = preservedMetaUuids.size > 0
  const allSelectedUuids = hasPreservedMeta ? new Set(messages.map((row) => row.uuid)) : undefined
  const walked = hasPreservedMeta ? new Set<string>() : undefined
  const emittedMeta = hasPreservedMeta ? new Set<string>() : undefined
  const chain: string[] = []

  function appendMeta(uuid: string) {
    selected.push({ uuid })
    locations.push(positions.get(uuid)!)
    sdkMessages.push(undefined)
  }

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
    if (walked && emittedMeta && allSelectedUuids && !walked.has(row.uuid)) {
      // Earlier selected rows have already emitted any meta records on their shared ancestry.
      walked.add(row.uuid)
      let cur = parentByUuid.get(row.uuid)
      while (cur !== undefined && !walked.has(cur)) {
        walked.add(cur)
        if (preservedMetaUuids.has(cur) && !allSelectedUuids.has(cur)) {
          chain.push(cur)
        }
        cur = parentByUuid.get(cur)
      }
      while (chain.length > 0) {
        const uuid = chain.pop()!
        emittedMeta.add(uuid)
        appendMeta(uuid)
      }
    }
    selected.push(entry)
    locations.push(location)
    sdkMessages.push(row)
  }
  if (emittedMeta && allSelectedUuids) {
    let hasRemainingMeta = false
    for (const uuid of preservedMetaUuids) {
      if (!emittedMeta.has(uuid) && !allSelectedUuids.has(uuid)) {
        hasRemainingMeta = true
        break
      }
    }
    if (hasRemainingMeta) {
      const lastUuid = messages.at(-1)!.uuid
      const childrenByParent = new Map<string, string[]>()
      for (const [child, parent] of parentByUuid) {
        if (allSelectedUuids.has(child)) {
          continue
        }
        const children = childrenByParent.get(parent)
        if (children) {
          children.push(child)
        } else {
          childrenByParent.set(parent, [child])
        }
      }
      const visited = new Set<string>([lastUuid])
      const stack: string[] = [lastUuid]
      while (stack.length > 0) {
        const node = stack.pop()!
        if (
          !allSelectedUuids.has(node) &&
          preservedMetaUuids.has(node) &&
          !emittedMeta.has(node) &&
          positions.has(node)
        ) {
          emittedMeta.add(node)
          appendMeta(node)
        }
        const children = childrenByParent.get(node)
        if (children) {
          for (let i = children.length - 1; i >= 0; i--) {
            const child = children[i]!
            if (!visited.has(child)) {
              visited.add(child)
              stack.push(child)
            }
          }
        }
      }
    }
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
