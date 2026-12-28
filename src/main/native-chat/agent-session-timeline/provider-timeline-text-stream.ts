import type {
  AgentJournalRenderItem,
  AgentJournalMessageItem,
  AgentJournalProducerLinkage
} from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  ProviderTimelineTextChannel,
  ProviderTimelineTextItem,
  ProviderTimelineJoin
} from './provider-timeline-event'
import type { ProviderTimelineState } from './provider-timeline-state'
import {
  providerTimelinePlacement,
  providerTimelineScopeItemIds,
  type ProviderTimelineContext
} from './provider-timeline-context'
import { providerKey, type ProviderTimelineRowId } from './provider-timeline-rows'
import { JOURNAL_TEXT_TAIL_WRITES } from '../agent-session-journal/text-tail/journal-text-tail-writes'
import { noteReplyTextGrowth } from '../../../shared/agent-session/view/live-read/agent-session-text-append'

export type ProviderTimelineStream = {
  id: string
  /** Named deltas and snapshots share the same row identity. */
  key: string
  row: ProviderTimelineRowId
  /** New rows use this scope; existing rows retain theirs. */
  scope: AgentJournalTurnScope
  scopeItemIds?: readonly string[]
  named: boolean
  channel: ProviderTimelineTextChannel
  producer: AgentJournalProducerLinkage | undefined
  /** Only the committed envelope is retained alongside the coalescer's one text buffer. */
  committed: { epoch: string; placement: Omit<AgentJournalRenderItem, 'body'> } | null
  /** The provider's authoritative text, including any content beyond the delta buffer limit. */
  snapshot?: string
  queuedLength: number
  /** True once a non-final save ran while tail writes were enabled and may need a closing fold. */
  mayHaveTail: boolean
  savedAt: number
  /** When its first words were seen; a slow save must not start the row after its end. */
  startedAt?: number
  pending: number
  closing: boolean
  /** Once a write finds a settled turn, later text cannot land. */
  stoppedIn: string | null
}

/** Whether a stream's text is live (unsaved) in `epoch`, given whether it has buffered text. */
export function providerTimelineTextIsLive(
  stream: ProviderTimelineStream,
  epoch: string,
  buffered: boolean
): boolean {
  return (
    stream.committed?.epoch === epoch &&
    (buffered || stream.snapshot !== undefined) &&
    !stream.closing &&
    stream.stoppedIn === null
  )
}

/** Whether any of `streams` has live text, without joining any stream's buffered text. */
export function providerTimelineHasLiveText(
  streams: Iterable<ProviderTimelineStream>,
  epoch: string,
  buffered: (id: string) => boolean
): boolean {
  for (const stream of streams) {
    if (providerTimelineTextIsLive(stream, epoch, buffered(stream.id))) {
      return true
    }
  }
  return false
}

export function providerTimelineLiveText(
  stream: ProviderTimelineStream,
  epoch: string,
  readSnapshot: () => { text: string } | null,
  /** A row no reader takes is not read. */
  takes?: (itemId: string) => boolean
): AgentJournalRenderItem[] {
  const committed = stream.committed
  if (!committed || takes?.(committed.placement.itemId) === false) {
    return []
  }
  if (committed.epoch !== epoch || stream.closing || stream.stoppedIn !== null) {
    return []
  }
  const snapshot = readSnapshot()
  if (!snapshot) {
    return []
  }
  const last = lastLiveRow.get(stream)
  const same = last?.placement === committed.placement
  if (same && last.length === snapshot.text.length) {
    return [last.item]
  }
  const item = { ...committed.placement, body: providerTimelineTextBody(stream, snapshot.text) }
  // Compared once here, so each reader's check that it extends what it holds is a reference compare.
  noteReplyTextGrowth(item, same ? last.item : undefined)
  lastLiveRow.set(stream, { placement: committed.placement, length: snapshot.text.length, item })
  return [item]
}

/** Each stream's last live row, reused while its text is unchanged. */
const lastLiveRow = new WeakMap<
  ProviderTimelineStream,
  { placement: object; length: number; item: AgentJournalRenderItem }
>()

export function providerTimelineTextBody(
  stream: ProviderTimelineStream,
  text: string
): AgentJournalMessageItem {
  return {
    kind: 'message',
    role: stream.channel === 'assistant' ? 'assistant' : 'reasoning',
    blocks: [{ type: 'text', text }],
    ...(stream.snapshot === undefined ? {} : { state: 'running' as const })
  }
}

/** One save of a stream's text; `final` (or disabled tail writes) folds any appended tail. */
export function providerTimelineTextResolution(
  stream: ProviderTimelineStream,
  text: string,
  final: boolean
) {
  return {
    kind: 'text-snapshot' as const,
    identity: stream.row.identity,
    body: providerTimelineTextBody(stream, text),
    scopeItemIds: stream.scopeItemIds,
    ...(final || !JOURNAL_TEXT_TAIL_WRITES ? { final: true as const } : {})
  }
}

/** Close saves owed text; when tails are enabled or were written for this stream, also one last fold save. */
export function providerTimelineCloseSaves(stream: ProviderTimelineStream, owed: number): boolean {
  return (
    owed !== stream.queuedLength ||
    ((stream.mayHaveTail || JOURNAL_TEXT_TAIL_WRITES) && stream.queuedLength > 0)
  )
}

/** Flush saves owed text, plus a final fold save when the stream is closing. */
export function providerTimelineFlushSaves(
  stream: ProviderTimelineStream,
  owed: number,
  final: boolean
): boolean {
  return final ? providerTimelineCloseSaves(stream, owed) : owed !== stream.queuedLength
}

/** Record an admitted save and latch whether a non-final write may have appended a tail. */
export function noteProviderTimelineQueued(
  stream: ProviderTimelineStream,
  length: number,
  final: boolean
): void {
  if (final || !JOURNAL_TEXT_TAIL_WRITES) {
    stream.mayHaveTail = false
  } else if (stream.queuedLength > 0 || stream.named) {
    stream.mayHaveTail = true
  }
  stream.queuedLength = length
  stream.pending += 1
}

export type ProviderTimelineStreamStart = {
  item: ProviderTimelineTextItem
  join: ProviderTimelineJoin | undefined
  channel: ProviderTimelineTextChannel
  producer: AgentJournalProducerLinkage | undefined
  state: ProviderTimelineState
  serial: number
}

export function createProviderTimelineStream(
  context: ProviderTimelineContext,
  streamKey: string,
  input: ProviderTimelineStreamStart
): ProviderTimelineStream {
  const { rows } = context
  const thread = input.join?.thread ?? null
  const named = 'id' in input.item
  const key = 'id' in input.item ? providerKey(input.item.id) : rows.minted('s', input.serial)
  return {
    id: `s${input.serial}`,
    key: streamKey,
    row: rows.item('item', key, thread),
    scope: providerTimelinePlacement(context, input.state, input.join),
    scopeItemIds: providerTimelineScopeItemIds(context, input.join),
    named,
    channel: input.channel,
    producer: input.producer,
    committed: null,
    queuedLength: 0,
    mayHaveTail: false,
    savedAt: 0,
    pending: 0,
    closing: false,
    stoppedIn: null
  }
}
