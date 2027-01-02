import {
  isToolResultBlock,
  type NativeChatBlock,
  type NativeChatMessage
} from '#shared/native-chat/native-chat-types'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readHermesChatTranscriptWithAliasesViaWorker } from '../ai-vault/scanners/hermes/session-scanner-hermes-worker'
import { journalKeyBatches } from '../native-chat/agent-session-journal/history/journal-key-batches'
import type { StructuredAgentSessionHistoryJournal } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import { HERMES_HISTORY_CHANGED_ERROR } from '../native-chat/transcript-history/hermes/transcript-hermes-errors'

const ITEM_READ_CONCURRENCY = 16

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  )
}

type CandidateEntry = { rowId: string; key: string }

export type OverlapPage = {
  messages: readonly NativeChatMessage[]
  candidateEntries: readonly (readonly CandidateEntry[])[]
  saved: ReadonlySet<string>
  lastSavedIndex: number
  nextCursor: string | null
  bytes: number
}

export type ToolRevision = {
  rowId: string
  canonicalItemId: string
  revision: number
  message: NativeChatMessage
  /** Index of the pending message that preserves the overwritten callId, or undefined if already saved elsewhere. */
  requiredPendingIndex?: number
}

export type HermesOverlapPlan = {
  revisions: ToolRevision[]
  pending: NativeChatMessage[]
  incompleteStraddleTimestamp: number | null
}

type SavedToolCandidate = {
  message: NativeChatMessage
  entries: CandidateEntry[]
}

type LoadedSavedTool = {
  candidateIndex: number
  message: NativeChatMessage
  rowId: string
  item: AgentJournalRenderItem
  expectedCallId: string | undefined
  storedCallId: string | undefined
}

export function hermesLegacyIdentity(
  sessionId: string,
  recordId: string
): AgentJournalItemIdentity {
  return { provider: 'legacy', agent: 'hermes', sessionId, recordId }
}

export function candidateEntriesFor(
  sessionId: string,
  message: NativeChatMessage,
  aliasIdsByMessageId: Record<string, string[]>
): CandidateEntry[] {
  return [message.id, ...(aliasIdsByMessageId[message.id] ?? [])].map((rowId) => ({
    rowId,
    key: agentJournalItemKey(hermesLegacyIdentity(sessionId, rowId))
  }))
}

export async function readSavedKeys(
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'savedItemIds'>,
  entries: readonly (readonly CandidateEntry[])[],
  check: () => void
): Promise<Set<string>> {
  const saved = new Set<string>()
  for (const keyBatch of journalKeyBatches(entries.flatMap((group) => group.map((e) => e.key)))) {
    for (const key of await reads.savedItemIds(keyBatch)) {
      saved.add(key)
    }
    check()
  }
  return saved
}

function toolResultCallId(
  blocks: readonly NativeChatBlock[]
): { callId: string | undefined } | null {
  const block = blocks.find(isToolResultBlock)
  return block ? { callId: block.callId } : null
}

/** Walks older pages for equal-timestamp tool rows when a pending tool straddles or retries behind the overlap page. */
async function collectStraddleToolCandidates(input: {
  dbPath: string
  sessionId: string
  targetTimestamps: ReadonlySet<number>
  startCursor: string
  initialBytes: number
  olderPageMessages: number
  maxReadBytes: number
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'savedItemIds'>
  signal: AbortSignal
  check: () => void
  onTool: (timestamp: number, candidate?: SavedToolCandidate) => void
  onReadError?: (error: unknown) => void
}): Promise<boolean> {
  const {
    dbPath,
    sessionId,
    targetTimestamps,
    olderPageMessages,
    maxReadBytes,
    reads,
    signal,
    check,
    onTool,
    onReadError
  } = input
  const minTargetTimestamp = Math.min(...targetTimestamps)
  let cursor: string | null = input.startCursor
  let bytes = input.initialBytes
  while (cursor !== null && bytes < maxReadBytes) {
    let olderPage: Awaited<ReturnType<typeof readHermesChatTranscriptWithAliasesViaWorker>>
    try {
      olderPage = await readHermesChatTranscriptWithAliasesViaWorker(
        { dbPath, sessionId, limit: olderPageMessages, olderThan: cursor },
        signal
      )
    } catch (error) {
      if (signal.aborted || isAbortError(error)) {
        throw error
      }
      check()
      if (error instanceof Error && error.message === HERMES_HISTORY_CHANGED_ERROR) {
        throw error
      }
      onReadError?.(error)
      return false
    }
    check()
    if (!olderPage) {
      break
    }
    bytes += olderPage.bytes
    const olderTools = olderPage.messages.filter(
      (message) =>
        message.role === 'tool' &&
        message.timestamp !== null &&
        targetTimestamps.has(message.timestamp)
    )
    if (olderTools.length > 0) {
      const olderEntries = olderTools.map((message) =>
        candidateEntriesFor(sessionId, message, olderPage.aliasIdsByMessageId)
      )
      const olderSaved = await readSavedKeys(reads, olderEntries, check)
      for (let index = 0; index < olderTools.length; index++) {
        const matched = olderEntries[index]!.filter((entry) => olderSaved.has(entry.key))
        const olderTool = olderTools[index]!
        onTool(
          olderTool.timestamp!,
          matched.length > 0 ? { message: olderTool, entries: matched } : undefined
        )
      }
    }
    const oldestTimestamp = olderPage.messages[0]?.timestamp ?? null
    if (oldestTimestamp === null || oldestTimestamp < minTargetTimestamp) {
      break
    }
    cursor = olderPage.nextCursor
  }
  return true
}

async function loadSavedToolItems(
  candidates: readonly SavedToolCandidate[],
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'item'>,
  check: () => void
): Promise<LoadedSavedTool[]> {
  const toLoad: {
    candidateIndex: number
    message: NativeChatMessage
    rowId: string
    key: string
    expectedCallId: string | undefined
  }[] = []
  for (let candidateIndex = 0; candidateIndex < candidates.length; candidateIndex++) {
    const candidate = candidates[candidateIndex]!
    const expected = toolResultCallId(candidate.message.blocks)
    if (!expected) {
      continue
    }
    for (const entry of candidate.entries) {
      toLoad.push({
        candidateIndex,
        message: candidate.message,
        rowId: entry.rowId,
        key: entry.key,
        expectedCallId: expected.callId
      })
    }
  }

  const loaded: LoadedSavedTool[] = []
  for (let offset = 0; offset < toLoad.length; offset += ITEM_READ_CONCURRENCY) {
    const chunk = toLoad.slice(offset, offset + ITEM_READ_CONCURRENCY)
    const items = await Promise.all(chunk.map((entry) => reads.item(entry.key)))
    check()
    for (let index = 0; index < chunk.length; index++) {
      const item = items[index]
      if (item?.body.kind !== 'message' || item.body.role !== 'tool') {
        continue
      }
      const stored = toolResultCallId(item.body.blocks)
      if (!stored) {
        continue
      }
      const meta = chunk[index]!
      loaded.push({
        candidateIndex: meta.candidateIndex,
        message: meta.message,
        rowId: meta.rowId,
        item,
        expectedCallId: meta.expectedCallId,
        storedCallId: stored.callId
      })
    }
  }
  return loaded
}

function resolveTimestampRevisions(
  loaded: readonly LoadedSavedTool[],
  pendingCallIndex: ReadonlyMap<string | undefined, number>,
  revisedItemIds: Set<string>
): ToolRevision[] {
  const matchedCandidates = new Set<number>()
  const matchedSavedByCallId = new Map<string | undefined, Set<string>>()
  for (const entry of loaded) {
    if (entry.storedCallId !== entry.expectedCallId) {
      continue
    }
    matchedCandidates.add(entry.candidateIndex)
    let ids = matchedSavedByCallId.get(entry.storedCallId)
    if (!ids) {
      ids = new Set()
      matchedSavedByCallId.set(entry.storedCallId, ids)
    }
    ids.add(entry.item.itemId)
  }

  const revisions: ToolRevision[] = []
  const revisedCandidates = new Set<number>()
  const revisedToCallId = new Map<string | undefined, number | undefined>()
  let added: boolean
  do {
    added = false
    for (const entry of loaded) {
      if (
        entry.storedCallId === entry.expectedCallId ||
        matchedCandidates.has(entry.candidateIndex) ||
        revisedCandidates.has(entry.candidateIndex) ||
        revisedItemIds.has(entry.item.itemId)
      ) {
        continue
      }
      const savedElsewhere = matchedSavedByCallId.get(entry.storedCallId)
      const preservedInSaved =
        savedElsewhere !== undefined &&
        (savedElsewhere.size > 1 || !savedElsewhere.has(entry.item.itemId))
      const pendingIndex = pendingCallIndex.get(entry.storedCallId)
      const hasRevisedAnchor = revisedToCallId.has(entry.storedCallId)
      if (!preservedInSaved && pendingIndex === undefined && !hasRevisedAnchor) {
        continue
      }
      const requiredPendingIndex = preservedInSaved
        ? undefined
        : (pendingIndex ?? revisedToCallId.get(entry.storedCallId))
      revisedCandidates.add(entry.candidateIndex)
      revisedItemIds.add(entry.item.itemId)
      revisions.push({
        rowId: entry.rowId,
        canonicalItemId: entry.item.itemId,
        revision: entry.item.revision,
        message: entry.message,
        ...(requiredPendingIndex !== undefined ? { requiredPendingIndex } : {})
      })
      if (!revisedToCallId.has(entry.expectedCallId)) {
        revisedToCallId.set(entry.expectedCallId, requiredPendingIndex)
      }
      added = true
    }
  } while (added)
  return revisions
}

/** Pre-#103363 imports folded equal-timestamp tool rows under the first row's ID with a later row's
 *  callId; revise that row to its own body whenever its stored callId is appended or already saved. */
export async function planFoldedToolResultRevisions(input: {
  dbPath: string
  sessionId: string
  overlap: OverlapPage
  pending: NativeChatMessage[]
  olderPageMessages: number
  maxReadBytes: number
  reads: Pick<StructuredAgentSessionHistoryJournal['reads'], 'savedItemIds' | 'item'>
  signal: AbortSignal
  check: () => void
  retryStraddleTimestamp?: number
  onStraddleReadError?: (error: unknown) => void
}): Promise<HermesOverlapPlan> {
  const {
    dbPath,
    sessionId,
    overlap,
    pending,
    olderPageMessages,
    maxReadBytes,
    reads,
    signal,
    check,
    retryStraddleTimestamp,
    onStraddleReadError
  } = input
  const toolCountByTimestamp = new Map<number, number>()
  const savedToolCandidates: SavedToolCandidate[] = []
  const countTool = (timestamp: number) => {
    toolCountByTimestamp.set(timestamp, (toolCountByTimestamp.get(timestamp) ?? 0) + 1)
  }

  for (let index = 0; index <= overlap.lastSavedIndex; index++) {
    const message = overlap.messages[index]!
    if (message.role !== 'tool' || message.timestamp === null) {
      continue
    }
    countTool(message.timestamp)
    const matched = overlap.candidateEntries[index]!.filter((entry) => overlap.saved.has(entry.key))
    if (matched.length > 0) {
      savedToolCandidates.push({ message, entries: matched })
    }
  }
  for (const message of pending) {
    if (message.role === 'tool' && message.timestamp !== null) {
      countTool(message.timestamp)
    }
  }

  const straddleTimestamp = overlap.messages[0]?.timestamp ?? null
  const straddleTargets = new Set<number>()
  if (
    straddleTimestamp !== null &&
    overlap.nextCursor !== null &&
    pending.some((message) => message.role === 'tool' && message.timestamp === straddleTimestamp)
  ) {
    straddleTargets.add(straddleTimestamp)
  }
  if (
    retryStraddleTimestamp !== undefined &&
    overlap.nextCursor !== null &&
    (straddleTimestamp === null || retryStraddleTimestamp <= straddleTimestamp)
  ) {
    straddleTargets.add(retryStraddleTimestamp)
  }
  let incompleteStraddleTimestamp: number | null = null
  if (straddleTargets.size > 0 && overlap.nextCursor !== null) {
    const completed = await collectStraddleToolCandidates({
      dbPath,
      sessionId,
      targetTimestamps: straddleTargets,
      startCursor: overlap.nextCursor,
      initialBytes: overlap.bytes,
      olderPageMessages,
      maxReadBytes,
      reads,
      signal,
      check,
      onReadError: onStraddleReadError,
      onTool: (timestamp, candidate) => {
        countTool(timestamp)
        if (candidate) {
          savedToolCandidates.push(candidate)
        }
      }
    })
    if (!completed) {
      incompleteStraddleTimestamp = Math.min(...straddleTargets)
    }
  }

  const candidatesByTimestamp = new Map<number, SavedToolCandidate[]>()
  for (const candidate of savedToolCandidates) {
    const ts = candidate.message.timestamp!
    if ((toolCountByTimestamp.get(ts) ?? 0) < 2) {
      continue
    }
    const list = candidatesByTimestamp.get(ts)
    if (list) {
      list.push(candidate)
    } else {
      candidatesByTimestamp.set(ts, [candidate])
    }
  }
  if (candidatesByTimestamp.size === 0) {
    return { revisions: [], pending, incompleteStraddleTimestamp }
  }

  const revisions: ToolRevision[] = []
  const revisedItemIds = new Set<string>()
  for (const [ts, candidates] of candidatesByTimestamp) {
    const pendingCallIndex = new Map<string | undefined, number>()
    for (let index = 0; index < pending.length; index++) {
      const message = pending[index]!
      if (message.role !== 'tool' || message.timestamp !== ts) {
        continue
      }
      const result = toolResultCallId(message.blocks)
      if (result && !pendingCallIndex.has(result.callId)) {
        pendingCallIndex.set(result.callId, index)
      }
    }
    const loaded = await loadSavedToolItems(candidates, reads, check)
    revisions.push(...resolveTimestampRevisions(loaded, pendingCallIndex, revisedItemIds))
  }

  return { revisions, pending, incompleteStraddleTimestamp }
}
