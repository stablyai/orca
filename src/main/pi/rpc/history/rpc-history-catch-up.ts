import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { JsonlRpcResponseError } from '../../../jsonl-rpc/peer-reply'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { runHistoryCatchUp } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import {
  createPiHistoryImportPlan,
  piBranchInTree,
  piBranchSince,
  piEntriesAnswerSchema,
  type PiEntriesAnswer,
  type PiSessionEntry
} from './rpc-history-import'
import {
  readPiHistoryJournalView,
  canContinuePiImport,
  type PiHistoryJournalView,
  piHistoryAnchor,
  type PiHistoryClaim
} from './rpc-history-journal-view'
import type { PiRpcConnection } from '../rpc-session'
import { readPiSessionLastEntryId } from './rpc-session-file-tail'
import {
  readPiSessionFileEntries,
  readPiSessionFileIndex,
  type PiSessionFileIndex
} from './rpc-session-file-entries'

export const PI_HISTORY_CATCH_UP_TIMEOUT_MS = 30_000

/** A claim at Pi's current leaf permits ongoing capture; a carried claim does not. */
export type PiHistoryCatchUp = { claim: PiHistoryClaim | null; current: boolean }

/** `get_entries`, whose oversized answer fails only this read. */
export async function readPiEntries(
  connection: Pick<PiRpcConnection, 'request'>,
  since: string | null,
  timeoutMs?: number
): Promise<PiEntriesAnswer> {
  return piEntriesAnswerSchema.parse(
    await connection.request('get_entries', since === null ? {} : { since }, {
      oversizedReply: 'reject',
      ...(timeoutMs === undefined ? {} : { timeoutMs })
    })
  )
}

// Pi has no writer lock; terminal writes are safe only while chat Pi is stopped. Reopen reloads disk.

/** Optional reconciliation never gates the open; a failure keeps the claim the chat already had. */
export async function catchUpPiSession(input: {
  connection: Pick<PiRpcConnection, 'request'>
  sessionId: string
  sessionFile: string
  /** Include directory forks, which preserve entry IDs. */
  lineage: ReadonlySet<string>
  claim: PiHistoryClaim | null
  sink: StructuredAgentSessionEventSink | undefined
  signal: AbortSignal
  assertCurrent: () => void
  timeoutMs?: number
  logger: StructuredAgentSessionLogger
  agent?: string
}): Promise<PiHistoryCatchUp> {
  const carried: PiHistoryCatchUp = { claim: input.claim, current: false }
  if (!input.sink) {
    return carried
  }
  let leaf: { entry: string | null } | undefined
  const outcome = await runHistoryCatchUp<PiHistoryJournalView>({
    agentName: 'Pi',
    scope: 'pi-history-catch-up',
    sessionId: input.sessionId,
    sink: input.sink,
    signal: input.signal,
    assertCurrent: input.assertCurrent,
    timeoutMs: input.timeoutMs ?? PI_HISTORY_CATCH_UP_TIMEOUT_MS,
    logger: input.logger,
    canContinue: canContinuePiImport,
    readView: (history, signal) =>
      readPiHistoryJournalView(history, input.lineage, signal, input.agent),
    prepare: async ({ view: readView, history, signal, deadline, check, yieldTurn, warn }) => {
      leaf = undefined
      const view = await readView()
      const read = async (since: string | null) => {
        check()
        const answer = await waitForPromiseWithSignal(
          readPiEntries(input.connection, since, Math.max(1, deadline - Date.now())),
          signal
        )
        check()
        return answer
      }
      const anchor = piHistoryAnchor(input.claim, view)
      if (!anchor && (view.ownWorkSequence > 0 || view.accounted.size > 0)) {
        leaf = { entry: await currentLeaf(input.sessionFile, read) }
        return null
      }
      // A later idle import can be on an abandoned branch. Try the saved ancestor before the full tree.
      const fallback = anchor && input.claim?.entry !== anchor ? input.claim?.entry : undefined
      let branch: { path: PiSessionEntry[]; rewound: boolean } | null = null
      try {
        let answer = anchor ? await readSince(read, anchor) : null
        branch = answer && anchor ? piBranchSince(answer, anchor) : null
        if (!branch && fallback) {
          answer = await readSince(read, fallback)
          branch = answer ? piBranchSince(answer, fallback) : null
        }
        if (!answer || !branch) {
          answer = await read(null)
          let inTree = piBranchInTree(answer, fallback ?? anchor)
          if (inTree === 'unknown-claim' && fallback) {
            inTree = piBranchInTree(answer, anchor)
          }
          if (inTree === 'unknown-claim') {
            leaf = { entry: answer.leafId }
            return null
          }
          if (!inTree) {
            warn('incomplete-history')
            return null
          }
          branch = inTree
        }
        leaf = { entry: answer.leafId }
      } catch (error) {
        if (!piEntryReadTooLarge(error)) {
          throw error
        }
        const salvaged = await readPiSessionFileBranch({
          sessionFile: input.sessionFile,
          claim: fallback ?? anchor,
          read,
          signal,
          check
        })
        if (salvaged.kind === 'unknown-claim') {
          leaf = { entry: salvaged.leafId }
          return null
        }
        if (salvaged.kind !== 'branch') {
          warn(salvaged.kind === 'incomplete' ? 'incomplete-history' : 'oversized-history', error)
          return null
        }
        leaf = { entry: salvaged.leafId }
        branch = { path: salvaged.path, rewound: salvaged.rewound }
      }
      if (!branch) {
        return null
      }
      return createPiHistoryImportPlan({
        sessionFile: input.sessionFile,
        agent: input.agent,
        epoch: history.cursor().epoch,
        reads: history.reads,
        path: branch.path.filter((entry) => !view.accounted.has(entry.id)),
        rewound: branch.rewound || !!fallback,
        divider: view.hasRows,
        check,
        yieldTurn
      })
    }
  })
  const history = input.sink.journalHistory?.()
  if (outcome === 'skipped' || !leaf || !history) {
    return carried
  }
  const cursor = await history.reads.cursor()
  return {
    claim:
      leaf.entry === null
        ? null
        : { entry: leaf.entry, epoch: cursor.epoch, sequence: cursor.sequence },
    current: true
  }
}

/** Pi answers a `since` its tree never held with this, so the caller reads the whole tree instead. */
function piUnknownEntryCursor(error: unknown): boolean {
  return (
    error instanceof JsonlRpcResponseError &&
    (error.message.startsWith('Entry not found') ||
      /^(?:未知的条目游标|Unknown entry cursor|Unknown entry)/.test(error.message))
  )
}

/** OMP refuses any reply over one RPC frame before the client sees a single entry. */
function piEntryReadTooLarge(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if (error.name === 'JsonlRpcReplyTooLargeError') {
    return true
  }
  return (
    error instanceof JsonlRpcResponseError &&
    /传输上限|超出上限|exceed(?:s|ed)? .{0,24}limit|(?:response|reply|frame) too large/i.test(
      error.message
    )
  )
}

/** A missing claim entry requires a whole-tree read. */
async function readSince(
  read: (since: string | null) => Promise<PiEntriesAnswer>,
  entry: string
): Promise<PiEntriesAnswer | null> {
  try {
    return await read(entry)
  } catch (error) {
    if (piUnknownEntryCursor(error)) {
      return null
    }
    throw error
  }
}

type PiSessionFileBranch =
  | { kind: 'branch'; leafId: string | null; path: PiSessionEntry[]; rewound: boolean }
  | { kind: 'unknown-claim'; leafId: string | null }
  | { kind: 'incomplete' }
  | { kind: 'unavailable' }

/**
 * Pi's reply can exceed its RPC frame, but the session file it loaded holds the same entries.
 * One cheap `since` read at the file tail keeps Pi's loaded leaf authoritative, so a navigated
 * leaf still selects the branch Pi would have answered.
 */
async function readPiSessionFileBranch(input: {
  sessionFile: string
  claim: string | null
  read: (since: string | null) => Promise<PiEntriesAnswer>
  signal: AbortSignal
  check: () => void
}): Promise<PiSessionFileBranch> {
  let index: PiSessionFileIndex | null
  try {
    index = await readPiSessionFileIndex(input.sessionFile, input.signal)
  } catch (error) {
    if (input.signal.aborted) {
      throw error
    }
    return { kind: 'unavailable' }
  }
  input.check()
  if (!index || index.tailId === null) {
    return { kind: 'unavailable' }
  }
  let hint: PiEntriesAnswer | null
  try {
    hint = await readSince(input.read, index.tailId)
  } catch (error) {
    if (input.signal.aborted) {
      throw error
    }
    return { kind: 'unavailable' }
  }
  input.check()
  // Without Pi's leaf the file tail is only a guess: a navigated leaf can sit earlier in the tree.
  if (hint === null) {
    return { kind: 'unavailable' }
  }
  const answered = new Map(hint.entries.map((entry) => [entry.id, entry]))
  const seen = new Set(index.entries.map((entry) => entry.id))
  const entries = [...index.entries]
  for (const entry of hint.entries) {
    if (!seen.has(entry.id)) {
      seen.add(entry.id)
      entries.push(entry)
    }
  }
  const inTree = piBranchInTree({ entries, leafId: hint.leafId }, input.claim)
  if (inTree === 'unknown-claim') {
    return { kind: 'unknown-claim', leafId: hint.leafId }
  }
  if (!inTree) {
    return { kind: 'incomplete' }
  }
  const missing = new Set(
    inTree.path.filter((entry) => !answered.has(entry.id)).map((entry) => entry.id)
  )
  if (missing.size > 0) {
    try {
      for (const [id, entry] of await readPiSessionFileEntries(
        input.sessionFile,
        missing,
        input.signal
      )) {
        answered.set(id, entry)
      }
    } catch (error) {
      if (input.signal.aborted) {
        throw error
      }
      return { kind: 'incomplete' }
    }
    input.check()
  }
  const path: PiSessionEntry[] = []
  for (const entry of inTree.path) {
    const hydrated = answered.get(entry.id)
    if (!hydrated) {
      return { kind: 'incomplete' }
    }
    path.push(hydrated)
  }
  return { kind: 'branch', leafId: hint.leafId, path, rewound: inTree.rewound }
}

/** Ask cheaply after the file tail when it matches Pi's loaded tree; otherwise read the whole tree. */
async function currentLeaf(
  sessionFile: string,
  read: (since: string | null) => Promise<PiEntriesAnswer>
): Promise<string | null> {
  const last = await readPiSessionLastEntryId(sessionFile).catch(() => null)
  const hinted = last === null ? null : await readSince(read, last)
  return (hinted ?? (await read(null))).leafId
}
