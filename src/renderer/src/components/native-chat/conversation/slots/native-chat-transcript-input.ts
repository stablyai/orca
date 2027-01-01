import type { NativeChatShownPauses } from '../turns/NativeChatLiveClock'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { NativeChatTurnStatus } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatResolvedPrompt } from '#shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { NativeChatTurnDiff } from '#shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatOpenedPullRequest } from '#shared/native-chat/tools/native-chat-opened-pull-requests'
import type { NativeChatTranscriptSlot } from './native-chat-transcript-slots'
import type { NativeChatRowTypography } from '../../viewport/virtualization/native-chat-row-height-estimate'
import type {
  NativeChatLeavingTurns,
  NativeChatTurnWatch
} from '../turns/use-native-chat-quiet-turn-leave'
import type { NativeChatSideChatForkOffer } from '../../messages/actions/native-chat-side-chat-fork-point'
import type { NativeChatSubagentHead } from '../../subagents/native-chat-subagent-scope'

import type { NativeChatMcpAppRef } from '#shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { OrchestrationSessionWorker } from '#shared/orchestration-session-workers'
import type { NativeChatMarkdownImageSources } from '#shared/native-chat/transcript/images/native-chat-generated-image-answers'
import type { NativeChatExpandedKeyAlias } from '../../messages/disclosure/native-chat-expanded-keys'

export type NativeChatTranscriptSlotsInput = {
  imageSources?: NativeChatMarkdownImageSources
  messages: readonly NativeChatMessage[]
  unresolvedRowIds?: ReadonlySet<string>
  typography?: NativeChatRowTypography
  turnKeys: readonly (string | undefined)[]
  /** The turn with only its tail loaded, so its rows cannot prove it quiet. */
  partialTurnKey?: string
  /** First exposed suffix cut for this visit: separates prepended/catch-up folds and protects painted partial turns. */
  paintedCut?: NativeChatPaintedCut
  /** An ended turn whose start is not loaded: folded, with no bar until its record loads. */
  cutTurnKey?: string
  /** The current turn owns the running clock and live rows; undefined before a turn opens. */
  liveTurnKey: string | undefined
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt>
  turnStatuses: {
    active: NativeChatTurnStatus | null
    completedByTurn: Readonly<Record<string, NativeChatTurnStatus>>
  }
  turnDiffs: ReadonlyMap<string, NativeChatTurnDiff>
  openedPullRequests?: ReadonlyMap<string, readonly NativeChatOpenedPullRequest[]>
  /** Turns the reader opened. Everything else with a duration stays folded. */
  expandedTurnKeys: ReadonlySet<string>
  isWorking: boolean
  queueSendsNext?: boolean
  /** Session-level lifecycle, which outlives a transcript that never said "done". */
  lifecycleWorking: boolean
  /** Only where `/btw` listens: find the newest response that offers Fork. */
  forkOffer?: NativeChatSideChatForkOffer
  /** Whether a pure usage-limit notice row still renders in the transcript (e.g. Antigravity sign-in recovery). */
  usageLimitNoticeDraws?: (message: NativeChatMessage) => boolean
  /** Subagents no roster row in this transcript names, each drawn as a head at its first row. */
  subagentHeads?: readonly NativeChatSubagentHead[]
  /** The chat's own workers, which tell back-to-back worker rows about one Dispatch. */
  workers?: readonly OrchestrationSessionWorker[]
  /** Quiet turns that just settled here: still drawn as they stood, marked to fade out, until they go. */
  leavingTurns?: NativeChatLeavingTurns
  /** The list last drawn, so a fading turn shows no row it had not drawn yet. */
  lastDrawn?: readonly NativeChatTranscriptSlot[]
  /** The turn last shown working, read as the list is built: if it just settled quiet, it leaves too. */
  turnWatch?: NativeChatTurnWatch
  /** The open reasoning block the live activity line discloses: its row takes no slot meanwhile. */
  liveThoughtIds?: readonly string[]
  /** Read as the list is built: which finished thoughts stand under one line. */
  shownPauses?: NativeChatShownPauses
  /** Agent rows here are a bot's answers, whose quiet marker never draws. */
  botAnswers?: boolean
  /** A bot's own chat: item bookkeeping leaves it, asks draw as Needs you cards, and background
   *  updates fold (`nativeChatBotChatFolds`). */
  botChat?: boolean
  unfoldBotUpdates?: boolean
  /** A subagent's sheet: read-only history whose replies draw no action row. */
  inSubagentSheet?: boolean
  foldedRequestMail?: ReadonlySet<string>
  /** Ask messages whose live items no longer wait on that ask, so they fold with updates. */
  resolvedAskMessageIds?: ReadonlySet<string>
  timedRows?: readonly { key: string; at: number }[]
  /** Whether this is an automation result the reader chose to see without a click, so no fold holds it. */
  opensAutomationResult?: (message: NativeChatMessage) => boolean
  /** Whether an MCP App is on screen, so its call stays out of the turn's fold. */
  showsMcpApp?: (app: NativeChatMcpAppRef) => boolean
}

export function parentQueueSendsNext(subagentId: string | null, queueSendsNext?: boolean): boolean {
  return subagentId === null && Boolean(queueSendsNext)
}

/** Strictly ascending sequence boundary node; prepending an older page allocates one node with zero copies. */
export type NativeChatFoldBoundary = {
  readonly seq: number
  readonly next: NativeChatFoldBoundary | null
}

export type NativeChatPaintedCut = {
  /** Strictly ascending sequence boundaries where painted pages began; older prepends stay separated. */
  readonly frozenFoldBoundaries?: NativeChatFoldBoundary
  readonly openingTailSeq?: number
  readonly openingTailIndex?: number
  /** Painted partial-turn members (`memberId -> opening partial turn key`) and their resolved keys/aliases. */
  readonly paintedPartials?: ReadonlyMap<string, string>
  readonly resolvedPartialTurnKeys?: ReadonlySet<string>
  readonly resolvedPartialAliases?: readonly NativeChatExpandedKeyAlias[]
}

function upperBound(sorted: readonly number[], seq: number, low = 0): number {
  let high = sorted.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (seq < sorted[mid]!) {
      high = mid
    } else {
      low = mid + 1
    }
  }
  return low
}

function createPrependZoneLookup(
  head: NativeChatFoldBoundary | undefined
): (seq: number) => number {
  if (!head) {
    return () => 0
  }
  let lowerSeq = -Infinity
  let cursor: NativeChatFoldBoundary | null = head
  let upperSeq = head.seq
  let zone = 0
  let sorted: number[] | undefined
  const jumpTo = (index: number): number => {
    zone = index
    lowerSeq = index > 0 ? sorted![index - 1]! : -Infinity
    upperSeq = index < sorted!.length ? sorted![index]! : Infinity
    return zone
  }
  return (seq: number): number => {
    if (seq >= lowerSeq) {
      if (seq < upperSeq) {
        return zone
      }
      if (sorted) {
        if (zone >= sorted.length) {
          return zone
        }
        return jumpTo(
          zone + 1 < sorted.length && seq < sorted[zone + 1]!
            ? zone + 1
            : upperBound(sorted, seq, zone + 1)
        )
      }
      while (cursor !== null && seq >= upperSeq) {
        lowerSeq = upperSeq
        zone += 1
        cursor = cursor.next
        upperSeq = cursor === null ? Infinity : cursor.seq
      }
      return zone
    }
    if (!sorted) {
      sorted = []
      for (let node: NativeChatFoldBoundary | null = head; node !== null; node = node.next) {
        sorted.push(node.seq)
      }
    }
    return jumpTo(upperBound(sorted, seq))
  }
}

export function createNativeChatPrependZoneCursor(
  cut?: NativeChatPaintedCut
): ((pos: NativeChatMessage['journalPosition']) => number | undefined) | undefined {
  const head = cut?.frozenFoldBoundaries
  if (!head) {
    return undefined
  }
  const lookup = createPrependZoneLookup(head)
  return (pos) => (pos ? lookup(pos.sequence) : undefined)
}

export function nativeChatResolvePaintedCut(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  cut?: NativeChatPaintedCut
): NativeChatPaintedCut | undefined {
  const partials = cut?.paintedPartials
  if (!partials?.size || cut?.resolvedPartialTurnKeys !== undefined) {
    return cut
  }
  const resolvedPartialTurnKeys = new Set<string>()
  let resolvedPartialAliases: NativeChatExpandedKeyAlias[] | undefined
  for (let i = 0, remaining = partials.size; i < rows.length && remaining > 0; i += 1) {
    const from = partials.get(rows[i]!.id)
    if (from === undefined) {
      continue
    }
    remaining -= 1
    const to = turnKeys[i]
    if (to !== undefined) {
      resolvedPartialTurnKeys.add(to)
      if (to !== from) {
        ;(resolvedPartialAliases ??= []).push({ from, to })
      }
    }
  }
  return {
    ...cut,
    resolvedPartialTurnKeys,
    ...(resolvedPartialAliases ? { resolvedPartialAliases } : {})
  }
}

export function nativeChatReanchoredExpanded(
  expanded: ReadonlySet<string>,
  cut?: NativeChatPaintedCut
): readonly NativeChatExpandedKeyAlias[] | undefined {
  const active =
    expanded.size > 0
      ? cut?.resolvedPartialAliases?.filter(({ from }) => expanded.has(from))
      : undefined
  return active?.length ? active : undefined
}

function isPastOpeningTail(
  pos: NonNullable<NativeChatMessage['journalPosition']>,
  seq: number | undefined,
  index = 0
): boolean {
  return seq !== undefined && (pos.sequence > seq || (pos.sequence === seq && pos.index > index))
}

function updateFrozenBoundaries(
  existing: NativeChatFoldBoundary | undefined,
  headSeq: number
): NativeChatFoldBoundary {
  if (!existing || headSeq < existing.seq) {
    return { seq: headSeq, next: existing ?? null }
  }
  let node: NativeChatFoldBoundary | null = existing
  while (node && node.seq < headSeq) {
    node = node.next
  }
  return node?.seq === headSeq ? node : { seq: headSeq, next: node }
}

export function createNativeChatCutZoneCursor(
  cut?: NativeChatPaintedCut
): ((pos: NativeChatMessage['journalPosition']) => number | undefined) | undefined {
  if (!cut || (cut.frozenFoldBoundaries === undefined && cut.openingTailSeq === undefined)) {
    return undefined
  }
  const { frozenFoldBoundaries, openingTailSeq, openingTailIndex = 0 } = cut
  const lookup = createPrependZoneLookup(frozenFoldBoundaries)
  return (pos) =>
    !pos
      ? undefined
      : isPastOpeningTail(pos, openingTailSeq, openingTailIndex)
        ? -1
        : lookup(pos.sequence)
}

function firstLoadedPositioned(
  rows: readonly NativeChatMessage[],
  isLoaded: (row: NativeChatMessage) => boolean
): { row: NativeChatMessage; pos: NonNullable<NativeChatMessage['journalPosition']> } | undefined {
  for (const row of rows) {
    const pos = row.journalPosition
    if (pos !== undefined && isLoaded(row)) {
      return { row, pos }
    }
  }
  return undefined
}

function updatePaintedPartials(
  existing: ReadonlyMap<string, string> | undefined,
  loadedIds: ReadonlySet<string> | undefined,
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  visiblePartialKey: string | undefined,
  isLoaded: (row: NativeChatMessage) => boolean
): ReadonlyMap<string, string> | undefined {
  let next: Map<string, string> | undefined
  let hasVisibleKey = false
  if (existing) {
    for (const [memberId, turnKey] of existing) {
      if (loadedIds !== undefined && !loadedIds.has(memberId)) {
        ;(next ??= new Map(existing)).delete(memberId)
      } else if (turnKey === visiblePartialKey) {
        hasVisibleKey = true
      }
    }
  }
  if (visiblePartialKey !== undefined && !hasVisibleKey) {
    const memberId = rows.find((row, i) => turnKeys[i] === visiblePartialKey && isLoaded(row))?.id
    if (memberId !== undefined && !(next ?? existing)?.has(memberId)) {
      ;(next ??= new Map(existing)).set(memberId, visiblePartialKey)
    }
  }
  return next ? (next.size > 0 ? next : undefined) : existing
}

export function createPaintedSuffixCut() {
  let anchor: {
    visitKey: string
    headMemberId: string
    headFirstRowId: string | undefined
    cut: NativeChatPaintedCut
  } | null = null
  return {
    read(visitKey: string, loadedIds?: ReadonlySet<string>): NativeChatPaintedCut | undefined {
      return !anchor || anchor.visitKey !== visitKey || loadedIds?.size === 0
        ? undefined
        : anchor.cut
    },
    commit(
      visitKey: string,
      loadedIds: ReadonlySet<string> | undefined,
      args: {
        isVisible?: boolean
        firstScreen?: unknown
        readPhase: string
        hasDrawnSlots: boolean
        hasJournal?: boolean
        readCurrent?: boolean
        openingTail?: { readonly sequence: number; readonly sequenceIndex?: number }
        structureRows: readonly NativeChatMessage[]
        turnKeys: readonly (string | undefined)[]
        partialTurnKey?: string
        foldedCutTurnKey?: string
      }
    ): void {
      if (anchor && anchor.visitKey !== visitKey) {
        anchor = null
      }
      if (
        args.readCurrent === undefined ||
        args.hasJournal === false ||
        args.isVisible === false ||
        args.firstScreen ||
        args.readPhase !== 'ready' ||
        !args.hasDrawnSlots
      ) {
        return
      }
      const isLoaded = (row: NativeChatMessage) => !loadedIds || loadedIds.has(row.id)
      const visiblePartialKey =
        args.partialTurnKey !== undefined && args.partialTurnKey !== args.foldedCutTurnKey
          ? args.partialTurnKey
          : undefined
      const { structureRows: rows, turnKeys } = args
      const nextPartials = (existing?: ReadonlyMap<string, string>) =>
        updatePaintedPartials(existing, loadedIds, rows, turnKeys, visiblePartialKey, isLoaded)
      if (anchor) {
        let nextCut = anchor.cut
        let nextHeadMemberId = anchor.headMemberId
        let nextHeadFirstRowId = anchor.headFirstRowId
        const topRowId = rows[0]?.id
        if (
          topRowId !== anchor.headFirstRowId ||
          (loadedIds !== undefined && !loadedIds.has(anchor.headMemberId))
        ) {
          nextHeadFirstRowId = topRowId
          const first = firstLoadedPositioned(rows, isLoaded)
          if (!first) {
            anchor = null
            return
          }
          nextHeadMemberId = first.row.id
          const frozenFoldBoundaries = updateFrozenBoundaries(
            nextCut.frozenFoldBoundaries,
            first.pos.sequence
          )
          const dropTail = isPastOpeningTail(
            first.pos,
            nextCut.openingTailSeq,
            nextCut.openingTailIndex
          )
          if (frozenFoldBoundaries !== nextCut.frozenFoldBoundaries || dropTail) {
            nextCut = {
              ...nextCut,
              frozenFoldBoundaries,
              ...(dropTail ? { openingTailSeq: undefined, openingTailIndex: undefined } : {})
            }
          }
        }
        const paintedPartials = nextPartials(nextCut.paintedPartials)
        if (paintedPartials !== nextCut.paintedPartials) {
          nextCut = { ...nextCut, paintedPartials }
        }
        if (
          nextCut !== anchor.cut ||
          nextHeadMemberId !== anchor.headMemberId ||
          nextHeadFirstRowId !== anchor.headFirstRowId
        ) {
          anchor = {
            visitKey,
            headMemberId: nextHeadMemberId,
            headFirstRowId: nextHeadFirstRowId,
            cut: nextCut
          }
        }
        return
      }
      const first = firstLoadedPositioned(rows, isLoaded)
      if (!first) {
        return
      }
      let tail =
        args.readCurrent === false && args.openingTail
          ? { sequence: args.openingTail.sequence, index: args.openingTail.sequenceIndex ?? 0 }
          : undefined
      if (args.readCurrent === false && !tail) {
        for (const row of rows) {
          const pos = row.journalPosition
          if (
            pos &&
            isLoaded(row) &&
            (!tail || isPastOpeningTail(pos, tail.sequence, tail.index))
          ) {
            tail = pos
          }
        }
      }
      const paintedPartials = nextPartials()
      anchor = {
        visitKey,
        headMemberId: first.row.id,
        headFirstRowId: rows[0]?.id,
        cut: {
          frozenFoldBoundaries: { seq: first.pos.sequence, next: null },
          ...(tail ? { openingTailSeq: tail.sequence, openingTailIndex: tail.index } : {}),
          ...(paintedPartials ? { paintedPartials } : {})
        }
      }
    }
  }
}
