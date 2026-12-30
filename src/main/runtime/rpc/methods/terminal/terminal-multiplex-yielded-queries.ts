import { isStatelessRendererReplyCsiQuery } from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import {
  EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
  scanTerminalReplyQuerySequences
} from '#shared/terminal/protocol/queries/terminal-reply-query-scan'
import type { UnreadTerminalOutput } from '#shared/terminal/output/unread-terminal-output'
import type { RuntimeTerminalDataMeta } from '../../../terminal/output/runtime-terminal-stream-consumers'
import type { TerminalMultiplexConnection } from './terminal-multiplex-connection'
import type { TerminalMultiplexStream, TerminalOutputChunk } from './terminal-stream-types'
import type { TerminalOutputFrameChunk } from '../../terminal/terminal-output-frame-chunks'
import { encodeTerminalStreamText } from '#shared/terminal/stream/terminal-stream-protocol'
import { getOutputAfterSnapshotSeq } from './terminal-stream-replay'

// Why: half of fish's 10s DA1 wait (fish-shell src/input/decode.rs LONG_READ_TIMEOUT); older replies risk landing at a prompt as junk.
const YIELDED_QUERY_MAX_AGE_MS = 5_000
// Room for a full-screen program's whole start-up burst, so its mode queries cannot evict the fence it waits on.
const YIELDED_QUERY_MAX_ENTRIES = 64
// Behind an image each one is replayed at once, so this only bounds what one flood of them can hold.
const QUERIES_BEHIND_IMAGE_MAX_ENTRIES = 4096

/** `discarded`: main dropped the carrying output unsent, so the next covering snapshot owes the replay.
 * `stateful`: the reply depends on screen or mode state, so only the snapshot it was buffered behind can replay it. */
export type YieldedTerminalQuery = {
  seq: number
  data: string
  at: number
  discarded?: true
  stateful?: true
  /** Another view had it coming as well, so whichever gets it first answers it, and main never does. */
  shared?: true
}

type ReplayedTerminalQuery = { seq: number; data: string }

/** The scanner also returns these, but they change state and expect no reply. */
function isMode2031Change(sequence: string): boolean {
  return sequence === '\x1b[?2031h' || sequence === '\x1b[?2031l'
}

/** Record queries main yielded solely to this stream at ingestion, so a later discard can hand them back. Returns whether `data` carried any reply query this view answers. */
export function recordYieldedTerminalQueries(
  runtime: TerminalMultiplexConnection['runtime'],
  stream: TerminalMultiplexStream,
  data: string,
  meta: RuntimeTerminalDataMeta | undefined
): boolean {
  const isSole = runtime.parts.views.isSoleRemoteTerminalQueryOwner(stream.ptyId)
  if (
    stream.isMobile ||
    typeof meta?.seq !== 'number' ||
    !(isSole || (stream.unreadOutput && stream.unreadOutput.output.readers.size > 1))
  ) {
    stream.yieldedQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    return false
  }
  // Why: frames split large events with per-slice seqs, so settle by each query's own end seq; transformed text can't map offsets to seq.
  const mapsToSeq = (meta.rawLength ?? data.length) === data.length
  const isBehindImage =
    meta.seq - (meta.rawLength ?? data.length) < (stream.recoveryImage?.seq ?? 0)
  const { queries, state } = scanTerminalReplyQuerySequences(
    data,
    meta.seq - data.length,
    mapsToSeq ? stream.yieldedQueryScan : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE,
    isBehindImage ? { ascii: false, anyReport: true } : undefined
  )
  stream.yieldedQueryScan = mapsToSeq ? state : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  const at = Date.now()
  for (const query of queries) {
    const seq = mapsToSeq ? query.endSeq : meta.seq
    if (!isSole) {
      if (!isMode2031Change(query.data)) {
        stream.yieldedQueries.push({ seq, data: query.data, at, shared: true })
      }
    } else if (isStatelessRendererReplyCsiQuery(query.data)) {
      stream.yieldedQueries.push({ seq, data: query.data, at })
    } else if ((stream.buffering || isBehindImage) && !isMode2031Change(query.data)) {
      stream.yieldedQueries.push({ seq, data: query.data, at, stateful: true })
    }
  }
  const maxEntries = isBehindImage ? QUERIES_BEHIND_IMAGE_MAX_ENTRIES : YIELDED_QUERY_MAX_ENTRIES
  let excess = stream.yieldedQueries.length - maxEntries
  if (excess > 0) {
    // Stateful queries go first: the fence a program waits on is stateless.
    stream.yieldedQueries = stream.yieldedQueries.filter(
      (query) => !query.stateful || excess-- <= 0
    )
    stream.yieldedQueries.splice(0, stream.yieldedQueries.length - maxEntries)
  }
  return isSole && queries.length > 0
}

/** Where the shared queries are that some view got, so another one behind an image leaves them to it. */
const sentSharedQueries = new WeakMap<UnreadTerminalOutput, Set<number>>()

function noteSharedQueriesSent(
  { unreadOutput }: TerminalMultiplexStream,
  queries: readonly YieldedTerminalQuery[]
): void {
  const shared = queries.filter((query) => query.shared)
  if (!unreadOutput || shared.length === 0) {
    return
  }
  const { output } = unreadOutput
  const oldest = Math.min(...[...output.readers].map(({ settledSeq }) => settledSeq))
  const open = [...(sentSharedQueries.get(output) ?? [])].filter((seq) => seq > oldest)
  sentSharedQueries.set(output, new Set([...open, ...shared.map(({ seq }) => seq)]))
}

export function settleDeliveredYieldedQueries(
  stream: TerminalMultiplexStream,
  deliveredSeq: number | undefined
): void {
  if (typeof deliveredSeq === 'number' && stream.yieldedQueries.length > 0) {
    noteSharedQueriesSent(
      stream,
      stream.yieldedQueries.filter((query) => query.seq <= deliveredSeq)
    )
    stream.yieldedQueries = stream.yieldedQueries.filter((query) => query.seq > deliveredSeq)
  }
}

export function settleReplayedYieldedQuery(
  stream: TerminalMultiplexStream,
  replayedQuery: ReplayedTerminalQuery
): void {
  const index = findYieldedQuery(stream, replayedQuery)
  if (index !== -1) {
    noteSharedQueriesSent(stream, stream.yieldedQueries.splice(index, 1))
  }
}

function findYieldedQuery(stream: TerminalMultiplexStream, target: ReplayedTerminalQuery): number {
  return stream.yieldedQueries.findIndex(
    (query) => query.seq === target.seq && query.data === target.data
  )
}

function markYieldedQueriesDiscarded(
  stream: TerminalMultiplexStream,
  throughSeq = Number.POSITIVE_INFINITY
): void {
  for (const query of stream.yieldedQueries) {
    if (query.seq <= throughSeq) {
      query.discarded = true
    }
  }
}

/** The queries in output that this viewer gets an image for, oldest first; those that it can no longer answer go. */
export function takeOwedQueries(
  stream: TerminalMultiplexStream,
  afterSeq: number,
  throughSeq: number
): ReplayedTerminalQuery[] {
  if (stream.yieldedQueries.length === 0) {
    return []
  }
  const cutoff = Date.now() - YIELDED_QUERY_MAX_AGE_MS
  const isReplaced = ({ seq }: YieldedTerminalQuery): boolean => seq > afterSeq && seq <= throughSeq
  // Late replies would land at a prompt as junk; a dropped stateful query also lost its state.
  stream.yieldedQueries = stream.yieldedQueries.filter(
    (query) => !isReplaced(query) || (query.at >= cutoff && !(query.stateful && query.discarded))
  )
  const sent = stream.unreadOutput && sentSharedQueries.get(stream.unreadOutput.output)
  return stream.yieldedQueries
    .filter((query) => isReplaced(query) && !(query.shared && sent?.has(query.seq)))
    .map(({ seq, data }) => ({ seq, data }))
}

/** Drop snapshot-buffered output unsent; its owed queries replay after the next covering snapshot. */
export function discardPendingMultiplexOutput(stream: TerminalMultiplexStream): void {
  markYieldedQueriesDiscarded(stream)
  stream.droppedThroughSeq = stream.pendingOutput.at(-1)?.meta?.seq ?? stream.droppedThroughSeq
  stream.pendingOutput.splice(0)
  stream.pendingOutputBytes = 0
  stream.pendingOutputOverflowed = false
}

/** ACK-queued frames dropped unsent (overflow trim, recovery cutoff) can no longer settle their queries. */
export function markYieldedQueriesDiscardedInFrames(
  stream: TerminalMultiplexStream,
  frames: readonly TerminalOutputFrameChunk[]
): void {
  let throughSeq: number | undefined
  for (const frame of frames) {
    if (typeof frame.seq === 'number') {
      throughSeq = Math.max(throughSeq ?? frame.seq, frame.seq)
    }
    const replayedIndex = frame.replayedQuery ? findYieldedQuery(stream, frame.replayedQuery) : -1
    if (replayedIndex !== -1) {
      stream.yieldedQueries[replayedIndex]!.discarded = true
    }
  }
  if (typeof throughSeq === 'number') {
    markYieldedQueriesDiscarded(stream, throughSeq)
  }
}

function isSnapshotQueryReplayFrame(frame: TerminalOutputFrameChunk): boolean {
  return frame.replayedQuery !== undefined || frame.replayedEscapeTail === true
}

/** Replays still queued for an older snapshot would re-enter its stale escape tail; the newer snapshot re-replays them. */
function purgeQueuedSnapshotQueryReplays(stream: TerminalMultiplexStream): void {
  const purged = stream.ackPendingOutput.filter(isSnapshotQueryReplayFrame)
  if (purged.length === 0) {
    return
  }
  stream.ackPendingOutput = stream.ackPendingOutput.filter(
    (frame) => !isSnapshotQueryReplayFrame(frame)
  )
  for (const frame of purged) {
    stream.ackPendingOutputBytes -= frame.bytes.byteLength
  }
  markYieldedQueriesDiscardedInFrames(stream, purged)
}

/** Snapshots preserve cells, not queries; replay covered queries through the viewer's ordered parser. */
export function replaySnapshotCoveredQueries(
  connection: TerminalMultiplexConnection,
  stream: TerminalMultiplexStream,
  chunks: readonly TerminalOutputChunk[],
  snapshotSeq: number | undefined,
  pendingEscapeTailAnsi?: string
): void {
  if (typeof snapshotSeq !== 'number') {
    return
  }
  purgeQueuedSnapshotQueryReplays(stream)
  if (stream.yieldedQueries.length === 0) {
    return
  }
  const isDiscardedCovered = (query: YieldedTerminalQuery): boolean =>
    query.discarded === true && query.seq <= snapshotSeq
  const cutoff = Date.now() - YIELDED_QUERY_MAX_AGE_MS
  // Late replies to long-dropped queries would land at a prompt as junk; a dropped stateful one also lost its state.
  stream.yieldedQueries = stream.yieldedQueries.filter((query) =>
    query.stateful
      ? !query.discarded && query.at >= cutoff
      : !isDiscardedCovered(query) || query.at >= cutoff
  )
  const replays: ReplayedTerminalQuery[] = stream.yieldedQueries
    .filter(isDiscardedCovered)
    .map(({ seq, data }) => ({ seq, data }))
  const remainingQueries = stream.yieldedQueries.filter((query) => !isDiscardedCovered(query))
  let scanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  for (const chunk of chunks) {
    const uncovered = getOutputAfterSnapshotSeq(chunk, snapshotSeq)
    const seq = chunk.meta?.seq
    if (typeof seq !== 'number' || uncovered === chunk) {
      scanState = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
      continue
    }
    const rawLength = chunk.meta?.rawLength ?? chunk.data.length
    const startSeq = seq - rawLength
    const coveredLength = chunk.data.length - (uncovered?.data.length ?? 0)
    const mapsToSeq = rawLength === chunk.data.length && !chunk.meta?.transformed
    const scan = scanTerminalReplyQuerySequences(
      chunk.data.slice(0, coveredLength),
      startSeq,
      mapsToSeq ? scanState : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    )
    scanState = mapsToSeq ? scan.state : EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
    for (const query of scan.queries) {
      const querySeq = mapsToSeq ? query.endSeq : seq
      const owedIndex = remainingQueries.findIndex(
        (owed) => owed.seq === querySeq && owed.data === query.data
      )
      if (owedIndex !== -1) {
        remainingQueries.splice(owedIndex, 1)
        replays.push({ seq: querySeq, data: query.data })
      }
    }
  }
  if (replays.length === 0) {
    return
  }
  // Seq-less output survives the viewer's snapshot cutoff; retain host-only settlement until actually sent.
  const frames: TerminalOutputFrameChunk[] = replays.map((query, index) => {
    const data = index === 0 && pendingEscapeTailAnsi ? `\x18${query.data}` : query.data
    return {
      bytes: encodeTerminalStreamText(data),
      displayLength: data.length,
      replayedQuery: query
    }
  })
  if (pendingEscapeTailAnsi) {
    // Cancel only the snapshot's partial parser command around queries, then restore it for the untouched live suffix.
    frames.push({
      bytes: encodeTerminalStreamText(pendingEscapeTailAnsi),
      displayLength: pendingEscapeTailAnsi.length,
      replayedEscapeTail: true
    })
  }
  if (
    stream.outputPaused ||
    (stream.ackPendingOutput.length === 0 && !stream.ackPendingOutputOverflowed)
  ) {
    for (const frame of frames) {
      connection.queueOrSendOutput(stream, frame)
    }
    return
  }
  // Snapshots bypass the ACK queue; replays must lead it to follow the snapshot, not output queued before it.
  stream.ackPendingOutput.unshift(...frames)
  for (const frame of frames) {
    stream.ackPendingOutputBytes += frame.bytes.byteLength
  }
}

/** Main answers recent stateless queries the view will now never receive; each was owned by this stream alone. */
export function answerUndeliveredYieldedQueries(
  runtime: TerminalMultiplexConnection['runtime'],
  stream: TerminalMultiplexStream
): void {
  const cutoff = Date.now() - YIELDED_QUERY_MAX_AGE_MS
  const data = stream.yieldedQueries
    .filter((query) => !query.stateful && !query.shared && query.at >= cutoff)
    .map((query) => query.data)
    .join('')
  stream.yieldedQueries = []
  stream.yieldedQueryScan = EMPTY_TERMINAL_REPLY_QUERY_SCAN_STATE
  if (data) {
    runtime.parts.views.answerYieldedTerminalQueries(stream.ptyId, data)
  }
}
