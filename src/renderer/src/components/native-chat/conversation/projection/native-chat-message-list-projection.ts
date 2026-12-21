import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  projectNativeChatTranscript,
  type NativeChatSubagentRow,
  type NativeChatTranscriptProjection
} from '../../../../../../shared/native-chat/transcript/native-chat-transcript-projection'
import {
  hostStatesTurnScopes,
  type NativeChatTurnJournal
} from '../../../../../../shared/native-chat/transcript/turns/native-chat-turn-membership'
import {
  compareNativeChatDisplayMessages as compareMessages,
  nativeChatDisplaySortRank,
  orderNativeChatDisplayMessages as orderMessages
} from '../../../../../../shared/native-chat/transcript/messages/native-chat-message-order'
import {
  buildNativeChatFoldUnits,
  type NativeChatFoldUnit
} from '../../../../../../shared/native-chat/transcript/folding/native-chat-fold-units'
import {
  nativeChatToolFoldKind,
  type NativeChatToolFoldKind
} from '../../../../../../shared/native-chat/tools/native-chat-tool-fold'
import { foldSubagentItems } from '../../../../../../shared/native-chat/transcript/subagents/native-chat-subagent-items'
import { stripNoiseMessages } from '../../../../../../shared/native-chat/transcript/messages/native-chat-noise'
import { isVisuallyEmptyNativeChatAssistantMessage } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import { agentJournalItemSubagentId } from '../../../../../../shared/agent-session/journal/agent-session-journal-producer'
import {
  noteStreamedTextStage,
  projectionBesideStreamedText,
  rowsBesideStreamedText
} from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  noteRevisedInPlace,
  positionsRevisedFrom
} from '../../../../../../shared/agent-session/view/revised-in-place-lists'
import { reuseUnits } from './native-chat-message-list-reuse'
import { subagentTurnKeys } from './native-chat-message-list-turns'
import {
  settleUnit,
  unitStarts,
  type NativeChatListScope,
  type NativeChatListState
} from './native-chat-message-list-units'

function sameRows<T>(
  left: readonly T[] | undefined,
  right: readonly T[],
  same: (a: T, b: T) => boolean
): boolean {
  return (
    left !== undefined &&
    left.length === right.length &&
    left.every((item, index) => same(item, right[index]!))
  )
}

const sameSubagentRow = (a: NativeChatSubagentRow, b: NativeChatSubagentRow): boolean =>
  a.message === b.message && a.turnKey === b.turnKey

function projectFully(
  messages: readonly NativeChatMessage[],
  journal: NativeChatTurnJournal | null | undefined,
  previous: NativeChatListState | null
): NativeChatListState {
  const ids = new Set(messages.map((message) => message.id))
  if (ids.size !== messages.length) {
    // Units are keyed by source id; duplicate ids take the plain fold and leave nothing to reuse.
    return {
      input: messages,
      ids,
      journal,
      projection: retainIdentity(
        projectNativeChatTranscript(messages, compareMessages, journal, orderMessages),
        previous?.projection
      ),
      scopes: [],
      place: new Map(),
      kinds: new Map(),
      turnKeys: null,
      ordered: false
    }
  }
  const held = new Map<string, NativeChatFoldUnit>()
  if (previous) {
    for (const scope of previous.scopes) {
      for (const unit of scope.units) {
        held.set(unit.sources[0]!.id, unit)
      }
    }
  }
  const kinds = new Map<NativeChatMessage, NativeChatToolFoldKind>()
  const place = new Map<NativeChatMessage, { scope: number; unit: number }>()
  const scopes: NativeChatListScope[] = []
  const agentRows = new Map<string, number>()
  let ordered = false
  const order = (rows: readonly NativeChatMessage[]) => {
    const sorted = orderMessages(rows)
    ordered = sorted.every(
      (row, index) =>
        row === rows[index] && row.journalPosition && nativeChatDisplaySortRank(row) === 0
    )
    return sorted
  }
  const projectScope = (rows: readonly NativeChatMessage[]): NativeChatMessage[] => {
    const grouped = foldSubagentItems(rows)
    for (let index = 0; index < grouped.length; index += 1) {
      const source = grouped[index]!
      kinds.set(source, previous?.kinds.get(source) ?? nativeChatToolFoldKind(source))
    }
    const ids = new Set(grouped.map((row) => row.id))
    const units = buildNativeChatFoldUnits(grouped, kinds, held, stripNoiseMessages, ids).map(
      (unit) => settleUnit(unit, held.get(unit.sources[0]!.id))
    )
    const agentId = rows[0] ? agentJournalItemSubagentId(rows[0]) : null
    const offset = agentId === null ? 0 : (agentRows.get(agentId) ?? 0)
    const scope = scopes.length
    const projected: NativeChatMessage[] = []
    for (let index = 0; index < units.length; index += 1) {
      const { sources, rows: unitRows } = units[index]!
      for (let i = 0; i < sources.length; i += 1) {
        place.set(sources[i]!, { scope, unit: index })
      }
      for (let i = 0; i < unitRows.length; i += 1) {
        projected.push(unitRows[i]!)
      }
    }
    const starts = unitStarts(units)
    if (agentId !== null) {
      agentRows.set(agentId, offset + projected.length)
    }
    scopes.push({ agentId, offset, ids, units, starts })
    return projected
  }
  const projected = projectNativeChatTranscript(
    messages,
    compareMessages,
    journal,
    order,
    projectScope
  )
  for (const scope of scopes) {
    const first =
      scope.agentId !== null && scope.units.some((unit) => unit.rows.length > 0)
        ? projected.subagentRows.get(scope.agentId)?.[scope.offset]
        : undefined
    if (first) {
      scope.turn = { key: first.turnKey }
    }
  }
  return {
    input: messages,
    ids,
    journal,
    projection: retainIdentity(projected, previous?.projection),
    scopes,
    place,
    kinds,
    turnKeys:
      journal && hostStatesTurnScopes(journal.items)
        ? projected.subagentRows.size > 0
          ? subagentTurnKeys(projected.subagentRows, journal.items)
          : new Map()
        : null,
    ordered
  }
}

function retainIdentity(
  projected: NativeChatTranscriptProjection,
  previous: NativeChatTranscriptProjection | undefined
): NativeChatTranscriptProjection {
  if (!previous) {
    return projected
  }
  const subagentRows = new Map<string, readonly NativeChatSubagentRow[]>()
  for (const [agentId, rows] of projected.subagentRows) {
    const prior = previous.subagentRows.get(agentId)
    subagentRows.set(agentId, prior && sameRows(prior, rows, sameSubagentRow) ? prior : rows)
  }
  const sameConversation = sameRows(previous.conversation, projected.conversation, Object.is)
  const sameSubagents =
    subagentRows.size === previous.subagentRows.size &&
    Array.from(subagentRows).every(([agentId, rows]) => previous.subagentRows.get(agentId) === rows)
  if (sameConversation && sameSubagents) {
    return previous
  }
  return {
    conversation: sameConversation ? previous.conversation : projected.conversation,
    subagentRows: sameSubagents ? previous.subagentRows : subagentRows
  }
}

/** Whether two journals give child rows the same turns: only streamed reply text may differ. */
function sameTurnJournalBesideStreamedText(
  next: NativeChatTurnJournal | null | undefined,
  prior: NativeChatTurnJournal | null | undefined
): boolean {
  if (next === prior || !next || !prior) {
    return next === prior
  }
  return (
    rowsBesideStreamedText(next.items) === rowsBesideStreamedText(prior.items) &&
    next.submissions === prior.submissions &&
    next.working === prior.working &&
    (next.latestTurn === prior.latestTurn ||
      JSON.stringify(next.latestTurn) === JSON.stringify(prior.latestTurn))
  )
}

type VisibleProjectionInput = {
  raw: readonly NativeChatMessage[]
  visible: readonly NativeChatMessage[]
  hiddenIndices: ReadonlySet<number> | null
}

function reviseVisibleMessages(
  messages: readonly NativeChatMessage[],
  previous: VisibleProjectionInput,
  revisedAt: readonly number[]
): VisibleProjectionInput | null {
  const hidden = previous.hiddenIndices
  if (!hidden) {
    return revisedAt.some((index) => isVisuallyEmptyNativeChatAssistantMessage(messages[index]!))
      ? null
      : { raw: messages, visible: messages, hiddenIndices: null }
  }
  let nextVisible: NativeChatMessage[] | null = null
  const visibleRevisedAt: number[] = []
  for (const rawIndex of revisedAt) {
    const wasHidden = hidden.has(rawIndex)
    if (isVisuallyEmptyNativeChatAssistantMessage(messages[rawIndex]!) !== wasHidden) {
      return null
    }
    if (wasHidden) {
      continue
    }
    let visibleIndex = rawIndex
    for (const hiddenIndex of hidden) {
      visibleIndex -= Number(hiddenIndex < rawIndex)
    }
    ;(nextVisible ??= previous.visible.slice())[visibleIndex] = messages[rawIndex]!
    visibleRevisedAt.push(visibleIndex)
  }
  if (!nextVisible) {
    return { raw: messages, visible: previous.visible, hiddenIndices: hidden }
  }
  noteRevisedInPlace(nextVisible, previous.visible, visibleRevisedAt)
  return { raw: messages, visible: nextVisible, hiddenIndices: hidden }
}

function collectVisibleMessages(
  messages: readonly NativeChatMessage[],
  previous: VisibleProjectionInput | null
): VisibleProjectionInput {
  if (messages === previous?.raw) {
    return previous
  }
  // Check only revised slots during streaming instead of rescanning the full transcript.
  const revisedAt = previous && positionsRevisedFrom(messages, previous.raw)
  const revised = revisedAt && reviseVisibleMessages(messages, previous, revisedAt)
  if (revised) {
    return revised
  }
  let hiddenIndices: Set<number> | null = null
  let visible: NativeChatMessage[] | null = null
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    if (isVisuallyEmptyNativeChatAssistantMessage(message)) {
      hiddenIndices ??= new Set()
      hiddenIndices.add(index)
      visible ??= messages.slice(0, index)
    } else if (visible) {
      visible.push(message)
    }
  }
  return { raw: messages, visible: visible ?? messages, hiddenIndices }
}

export function createNativeChatMessageListProjection(): (
  messages: NativeChatMessage[],
  journal?: NativeChatTurnJournal | null
) => NativeChatTranscriptProjection {
  let state: NativeChatListState | null = null
  let previousVisible: VisibleProjectionInput | null = null
  return (messages, journal) => {
    const previous = state
    const nextVisible = collectVisibleMessages(messages, previousVisible)
    const reused = state && reuseUnits(state, nextVisible.visible, journal)
    state = reused ?? projectFully(nextVisible.visible, journal, state)
    // A subagent's streaming reply changes only text, so scans that read none (turn diffs, opened
    // pull requests) keep what they built for the rows it revised.
    if (
      previous &&
      previousVisible &&
      nextVisible.visible.length === previous.input.length &&
      ((!nextVisible.hiddenIndices && !previousVisible.hiddenIndices) ||
        reused !== null ||
        nextVisible.visible.every((message, index) => message.id === previous.input[index]!.id)) &&
      projectionBesideStreamedText(messages) ===
        projectionBesideStreamedText(previousVisible.raw) &&
      sameTurnJournalBesideStreamedText(journal, previous.journal)
    ) {
      noteStreamedTextStage(state.projection.subagentRows, previous.projection.subagentRows)
    }
    previousVisible = nextVisible
    return state.projection
  }
}
