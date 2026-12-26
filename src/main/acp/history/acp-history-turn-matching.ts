import { spellProviderTimelineKey } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { vibeEntryRangeKey } from '../../native-chat/agent-session-journal/forks/vibe-fork-mapping'
import { OrderedAvailability } from './acp-history-ordered-availability'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { isHistoricalProviderTimelineItem } from '../../native-chat/agent-session-timeline/provider-timeline-history'
import type { AcpHistoryItem } from './acp-history-journal-overlay'
import type { AcpIdentifiedHistoryTurn } from './acp-history-replay'
import type { AcpHistoryScope } from './acp-history-translation'
import {
  acpHistoryHasOutput,
  type AcpNativeTurn,
  type AcpPromptWords
} from './acp-history-turn-content'
import { AcpUnansweredPrompts } from './acp-history-unanswered-prompts'

export type AcpHistoryCandidate = { source: AcpIdentifiedHistoryTurn; items: AcpHistoryItem[] }
export type AcpHistoryReadJournal = {
  copiedVibeTurns?: ReadonlySet<string>
  /** Chat-sent turns in sequence order. */
  natives: readonly AcpNativeTurn[]
  /** What was sent while a turn ran, by that turn. */
  followups: ReadonlyMap<string, readonly { words: AcpPromptWords }[]>
  selfOpenedTurns: ReadonlySet<string>
  latestTurnItemId: string | null
  /** Whether any row was adopted from the provider session. */
  adoptedAny: boolean
  /** Adopted rows a candidate names: record ID to sequence. */
  adopted: ReadonlyMap<string, number>
  /** Saved candidate turn rows and their openers. */
  item: (key: string) => AgentJournalRenderItem | null
  /** The turn a saved candidate row is placed in. */
  placement: (key: string) => { turnItemId: string | null; sequence: number } | null
}

/** The adopted record IDs that can stand for a replayed turn's messages. */
export function acpAdoptedRecordIds(messageIds: readonly string[]): string[] {
  return messageIds.flatMap((id) =>
    ['', 'opencode:'].flatMap((prefix) =>
      ['', ':reasoning', ':omission'].map((suffix) => `${prefix}${id}${suffix}`)
    )
  )
}

type MatchedTurnKind = 'native' | 'imported' | 'adopted'
type TurnMatches = {
  kind: Map<string, MatchedTurnKind>
  /** Replayed turn to the index of the chat-sent turn it is. */
  matched: Map<string, number>
}
/** What this chat's own rows say about one replayed turn. */
type SavedTurn = {
  owners: ReadonlySet<number>
  /** Earliest output of it filed under a turn the agent opened itself. */
  selfOpenedSequence: number | undefined
  heldTurn: AgentJournalRenderItem | undefined
}

function matchesVibeForkCheckpoint(
  sessionId: string,
  copied: ReadonlySet<string> | undefined,
  source: AcpIdentifiedHistoryTurn
) {
  if (!copied?.size || !source.vibeTurnId) {
    return false
  }
  const matches = (value: string) =>
    copied.has(spellProviderTimelineKey(sessionId, { source: 'provider', value }))
  if (matches(source.vibeTurnId)) {
    return true
  }
  const steer = source.observations.findLast((item) => 'boundary' in item)
  return !!source.user && matches(vibeEntryRangeKey(source.turn, steer?.eventId ?? source.turn))
}

function readSavedTurn(
  journal: AcpHistoryReadJournal,
  nativeIndex: ReadonlyMap<string, number>,
  items: readonly AcpHistoryItem[],
  check: () => void
): SavedTurn {
  const owners = new Set<number>()
  let selfOpenedSequence: number | undefined
  let heldTurn: AgentJournalRenderItem | undefined
  for (const item of items) {
    check()
    const ownKey = agentJournalItemKey(item.identity)
    if (item.body.kind === 'turn') {
      heldTurn = journal.item(ownKey) ?? undefined
      const native = heldTurn && nativeIndex.get(heldTurn.itemId)
      if (native !== undefined) {
        owners.add(native)
      }
    } else if (acpHistoryHasOutput(item.body)) {
      const placement = journal.placement(ownKey)
      const native = nativeIndex.get(placement?.turnItemId ?? '')
      if (native !== undefined) {
        owners.add(native)
      } else if (placement?.turnItemId && journal.selfOpenedTurns.has(placement.turnItemId)) {
        selfOpenedSequence = Math.min(selfOpenedSequence ?? Infinity, placement.sequence)
      }
    }
  }
  return { owners, selfOpenedSequence, heldTurn }
}

function latestSequence(sequences: readonly number[], check: () => void): number {
  let latest = -Infinity
  for (const sequence of sequences) {
    check()
    latest = Math.max(latest, sequence)
  }
  return latest
}

/** The first chat-sent turn at or after `sequence`. */
function firstNativeFrom(
  natives: readonly AcpNativeTurn[],
  sequence: number,
  check: () => void
): number {
  let low = 0
  let high = natives.length
  while (low < high) {
    check()
    const middle = Math.floor((low + high) / 2)
    if (natives[middle].sequence < sequence) {
      low = middle + 1
    } else {
      high = middle
    }
  }
  return low
}

/** Uses up each sent prompt whose answer already places it, so the same words sent elsewhere can't claim it. */
function settlePlacedPrompts(
  unanswered: AcpUnansweredPrompts,
  candidates: readonly AcpHistoryCandidate[],
  { kind, matched }: TurnMatches,
  edges: ReadonlyMap<string, number>,
  check: () => void
): void {
  const seen = new Set<string>()
  const opened = new Set<number>()
  for (const { source } of candidates) {
    check()
    const { turn: id, words } = source
    const exact = matched.get(id)
    const place = exact ?? (kind.get(id) === 'native' ? (edges.get(id) ?? 0) - 1 : -1)
    const prompt = words?.join('\n')
    if (!prompt || place < 0 || seen.has(id)) {
      continue
    }
    seen.add(id)
    if (exact !== undefined && !opened.has(exact) && unanswered.opened(prompt, exact)) {
      opened.add(exact)
    } else {
      unanswered.settle(prompt, place)
    }
  }
}

/** Pairs leftover replayed prompts with chat-sent ones of the same words, never crossing a turn already placed. */
function matchByPromptText(
  { natives, followups }: Pick<AcpHistoryReadJournal, 'natives' | 'followups'>,
  candidates: readonly AcpHistoryCandidate[],
  { kind, matched }: TurnMatches,
  boundaries: ReadonlyMap<string, number>,
  check: () => void
): void {
  const claimed = new Set(matched.values())
  const edges = new Map<string, number>()
  for (const [id, sequence] of boundaries) {
    edges.set(id, firstNativeFrom(natives, sequence, check))
  }
  const occurrences = new Map<string, number[]>()
  const positions: number[] = []
  for (const [index, { source }] of candidates.entries()) {
    check()
    const held = occurrences.get(source.turn) ?? []
    held.push(index)
    occurrences.set(source.turn, held)
    positions.push(index)
  }
  const anchors = new OrderedAvailability(positions, check, false)
  for (const [index, { source }] of candidates.entries()) {
    check()
    if (matched.has(source.turn) || edges.has(source.turn)) {
      anchors.set(index, true)
    }
  }
  const unanswered = new AcpUnansweredPrompts(natives, followups, claimed, check)
  settlePlacedPrompts(unanswered, candidates, { kind, matched }, edges, check)
  let floor = -1
  for (const [index, candidate] of candidates.entries()) {
    check()
    const id = candidate.source.turn
    const exact = matched.get(id)
    if (exact !== undefined) {
      floor = exact
      continue
    }
    const edge = edges.get(id)
    if (edge !== undefined) {
      floor = edge - 1
      continue
    }
    if (kind.has(id) || candidate.items.some((item) => acpHistoryHasOutput(item.body))) {
      continue
    }
    const prompt = candidate.source.words?.join('\n')
    if (!prompt) {
      continue
    }
    const nextAnchor = anchors.after(index)
    const nextId = nextAnchor && candidates[nextAnchor.value].source.turn
    const next = nextId === undefined ? undefined : matched.get(nextId)
    // The next placed prompt can be one sent into the same turn.
    const ceiling = next === undefined ? (edges.get(nextId ?? '') ?? natives.length) : next + 1
    const native = unanswered.claim(prompt, floor, ceiling)
    if (native === undefined) {
      continue
    }
    kind.set(id, 'native')
    matched.set(id, native)
    floor = native
    for (const position of occurrences.get(id) ?? []) {
      check()
      if (position > index) {
        anchors.set(position, true)
      }
    }
  }
}

/** One source index supplies both exact coverage proof and the candidate bodies to reconcile. */
export function matchAcpHistoryTurns(
  scope: AcpHistoryScope,
  journal: AcpHistoryReadJournal,
  candidates: readonly AcpHistoryCandidate[],
  importedAt: number | null,
  requests: ReadonlySet<string>,
  check: () => void,
  covered?: ReadonlySet<string>
) {
  const { natives, adopted } = journal
  const nativeIndex = new Map(natives.map((native, index) => [native.itemId, index]))
  const byPromptId = scope.identity === 'prompt-id'
  if (byPromptId && journal.adoptedAny && importedAt === null) {
    throw new Error('no-legacy-origin')
  }
  const kind: TurnMatches['kind'] = new Map()
  const matched: TurnMatches['matched'] = new Map()
  // Journal sequences that turns placed without a chat-sent match hold.
  const boundaries = new Map<string, number>()
  const predatesImport = ({ startedAt }: AcpIdentifiedHistoryTurn): boolean =>
    byPromptId && importedAt !== null && startedAt !== null && startedAt <= importedAt

  for (const { source, items } of candidates) {
    check()
    const { turn } = source
    if (
      covered?.has(turn) ||
      matchesVibeForkCheckpoint(scope.providerSessionId, journal.copiedVibeTurns, source)
    ) {
      kind.set(turn, 'adopted')
      continue
    }
    const { owners, selfOpenedSequence, heldTurn } = readSavedTurn(
      journal,
      nativeIndex,
      items,
      check
    )
    const [native] = owners
    const historical =
      heldTurn && isHistoricalProviderTimelineItem(heldTurn, journal.item) ? heldTurn : undefined
    if (owners.size > 1 || (historical && native !== undefined)) {
      throw new Error('conflicting-history-owners')
    }
    if (native !== undefined) {
      kind.set(turn, 'native')
      matched.set(turn, native)
    } else if (byPromptId && requests.has(turn)) {
      kind.set(turn, 'native')
    } else if (
      selfOpenedSequence !== undefined &&
      !(scope.agent === 'mistral-vibe' && historical)
    ) {
      kind.set(turn, 'native')
      boundaries.set(turn, Math.min(selfOpenedSequence, historical?.sequence ?? Infinity))
    } else if (historical) {
      kind.set(turn, 'imported')
      boundaries.set(turn, historical.sequence)
    } else if (heldTurn) {
      throw new Error('unowned-history-turn')
    } else {
      const adoptedSequences = acpAdoptedRecordIds(source.messageIds).flatMap(
        (recordId) => adopted.get(recordId) ?? []
      )
      if (adoptedSequences.length || predatesImport(source)) {
        kind.set(turn, 'adopted')
      }
      if (adoptedSequences.length && !byPromptId) {
        boundaries.set(turn, latestSequence(adoptedSequences, check))
      }
    }
  }
  if (!byPromptId) {
    matchByPromptText(journal, candidates, { kind, matched }, boundaries, check)
  }
  return { natives, kind, matched }
}
