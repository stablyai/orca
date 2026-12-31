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
  /** Whether an MCP App is on screen, so its call stays out of the turn's fold. */
  showsMcpApp?: (app: NativeChatMcpAppRef) => boolean
}

export function parentQueueSendsNext(subagentId: string | null, queueSendsNext?: boolean): boolean {
  return subagentId === null && Boolean(queueSendsNext)
}

type NativeChatPaintedCut = {
  readonly frozenFoldBoundarySeq?: number
  readonly openingTailSeq?: number
  readonly openingTailIndex?: number
  /** Stable painted member id, opening turn key, and resolved key (`null` = absent) of a partial turn. */
  readonly paintedPartialMemberId?: string
  readonly paintedPartialTurnKey?: string
  readonly resolvedPartialTurnKey?: string | null
}

export function nativeChatResolvePaintedCut(
  rows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  cut?: NativeChatPaintedCut
): NativeChatPaintedCut | undefined {
  const id = cut?.paintedPartialMemberId
  if (id === undefined || cut?.resolvedPartialTurnKey !== undefined) {
    return cut
  }
  const key = turnKeys[rows.findIndex((row) => row.id === id)]
  return { ...cut, resolvedPartialTurnKey: key ?? null }
}

export function nativeChatReanchoredExpanded(
  expanded: ReadonlySet<string>,
  cut?: NativeChatPaintedCut
): NativeChatExpandedKeyAlias | undefined {
  const from = cut?.paintedPartialTurnKey
  const to = cut?.resolvedPartialTurnKey
  return from && to && to !== from && expanded.has(from) ? { from, to } : undefined
}

export function nativeChatCutZone(
  pos: NativeChatMessage['journalPosition'],
  { frozenFoldBoundarySeq, openingTailSeq, openingTailIndex }: NativeChatPaintedCut
): -1 | 0 | 1 | undefined {
  if (!pos) {
    return undefined
  }
  return frozenFoldBoundarySeq !== undefined && pos.sequence < frozenFoldBoundarySeq
    ? -1
    : openingTailSeq !== undefined &&
        (pos.sequence > openingTailSeq ||
          (pos.sequence === openingTailSeq && pos.index > (openingTailIndex ?? 0)))
      ? 1
      : 0
}

export function createPaintedSuffixCut() {
  let anchor:
    | { visitKey: string; cleared: true }
    | { visitKey: string; cleared?: false; firstMemberId: string; cut: NativeChatPaintedCut }
    | null = null
  return {
    read(visitKey: string, loadedIds?: ReadonlySet<string>): NativeChatPaintedCut | undefined {
      return !anchor ||
        anchor.cleared ||
        anchor.visitKey !== visitKey ||
        (loadedIds && !loadedIds.has(anchor.firstMemberId))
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
        structureRows: readonly NativeChatMessage[]
        turnKeys: readonly (string | undefined)[]
        partialTurnKey?: string
        foldedCutTurnKey?: string
      }
    ): void {
      if (anchor && anchor.visitKey !== visitKey) {
        anchor = null
      }
      if (args.readCurrent === undefined || args.hasJournal === false) {
        return
      }
      const isLoaded = (row: NativeChatMessage) => !loadedIds || loadedIds.has(row.id)
      const visiblePartialKey =
        args.partialTurnKey !== undefined && args.partialTurnKey !== args.foldedCutTurnKey
          ? args.partialTurnKey
          : undefined
      if (anchor) {
        if (!anchor.cleared && loadedIds && !loadedIds.has(anchor.firstMemberId)) {
          anchor = { visitKey, cleared: true }
        } else if (
          !anchor.cleared &&
          anchor.cut.paintedPartialMemberId === undefined &&
          visiblePartialKey !== undefined &&
          args.isVisible !== false &&
          !args.firstScreen &&
          args.readPhase === 'ready' &&
          args.hasDrawnSlots
        ) {
          const paintedPartialMemberId = args.structureRows.find(
            (row, i) => args.turnKeys[i] === visiblePartialKey && isLoaded(row)
          )?.id
          if (paintedPartialMemberId) {
            anchor = {
              ...anchor,
              cut: {
                ...anchor.cut,
                paintedPartialMemberId,
                paintedPartialTurnKey: visiblePartialKey
              }
            }
          }
        }
        return
      }
      if (
        args.isVisible === false ||
        args.firstScreen ||
        args.readPhase !== 'ready' ||
        !args.hasDrawnSlots
      ) {
        return
      }
      let first: NativeChatMessage | undefined
      let firstPos: NativeChatMessage['journalPosition']
      for (const row of args.structureRows) {
        const pos = row.journalPosition
        if (pos !== undefined && isLoaded(row)) {
          first = row
          firstPos = pos
          break
        }
      }
      if (!first || !firstPos) {
        return
      }
      let tail: NativeChatMessage['journalPosition']
      if (args.readCurrent === false) {
        for (let index = args.structureRows.length - 1; index >= 0; index -= 1) {
          const row = args.structureRows[index]!
          const pos = row.journalPosition
          if (pos !== undefined && isLoaded(row)) {
            tail = pos
            break
          }
        }
      }
      const paintedPartialMemberId =
        visiblePartialKey === undefined
          ? undefined
          : args.structureRows.find(
              (row, i) => args.turnKeys[i] === visiblePartialKey && isLoaded(row)
            )?.id
      anchor = {
        visitKey,
        firstMemberId: first.id,
        cut: {
          frozenFoldBoundarySeq: firstPos.sequence,
          ...(tail ? { openingTailSeq: tail.sequence, openingTailIndex: tail.index } : {}),
          ...(paintedPartialMemberId
            ? { paintedPartialMemberId, paintedPartialTurnKey: visiblePartialKey }
            : {})
        }
      }
    }
  }
}
