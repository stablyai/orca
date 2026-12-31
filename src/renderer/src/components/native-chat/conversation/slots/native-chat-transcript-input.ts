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

export type NativeChatTranscriptSlotsInput = {
  imageSources?: NativeChatMarkdownImageSources
  messages: readonly NativeChatMessage[]
  unresolvedRowIds?: ReadonlySet<string>
  typography?: NativeChatRowTypography
  turnKeys: readonly (string | undefined)[]
  /** The turn with only its tail loaded, so its rows cannot prove it quiet. */
  partialTurnKey?: string
  /** Partial turn key already painted on this visit's first exposed commit; keep it visible on prepend. */
  paintedPartialTurnKey?: string
  /** Oldest sequence of this visit's first exposed suffix; older prepends stay separate from it. */
  frozenFoldBoundarySeq?: number
  /** Opening tail position while catching up; newer additions start a separate run. */
  openingTailSeq?: number
  openingTailIndex?: number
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

type PaintedSuffixAnchor =
  | { visitKey: string; generation: number; cleared: true }
  | {
      visitKey: string
      generation: number
      cleared?: false
      frozenFoldBoundarySeq: number
      firstMemberId: string
      paintedPartialTurnKey: string | undefined
      openingTailSeq: number | undefined
      openingTailIndex: number | undefined
    }

type PaintedCut = {
  frozenFoldBoundarySeq: number | undefined
  paintedPartialTurnKey: string | undefined
  openingTailSeq: number | undefined
  openingTailIndex: number | undefined
}

const NO_PAINTED_CUT: PaintedCut = {
  frozenFoldBoundarySeq: undefined,
  paintedPartialTurnKey: undefined,
  openingTailSeq: undefined,
  openingTailIndex: undefined
}

export function createPaintedSuffixCut() {
  let anchor: PaintedSuffixAnchor | null = null
  return {
    read(visitKey: string, generation: number, loadedMessageIds?: ReadonlySet<string>): PaintedCut {
      if (
        !anchor ||
        anchor.cleared ||
        anchor.visitKey !== visitKey ||
        anchor.generation !== generation ||
        (loadedMessageIds && !loadedMessageIds.has(anchor.firstMemberId))
      ) {
        return NO_PAINTED_CUT
      }
      return {
        frozenFoldBoundarySeq: anchor.frozenFoldBoundarySeq,
        paintedPartialTurnKey: anchor.paintedPartialTurnKey,
        openingTailSeq: anchor.openingTailSeq,
        openingTailIndex: anchor.openingTailIndex
      }
    },
    commit(args: {
      visitKey: string
      generation: number
      readCurrent: boolean | undefined
      isExposed: boolean
      hasDrawnSlots: boolean
      loadedMessageIds?: ReadonlySet<string>
      structureRows: readonly NativeChatMessage[]
      partialTurnKey: string | undefined
    }): void {
      if (anchor && anchor.visitKey !== args.visitKey) {
        anchor = null
      }
      if (anchor) {
        if (
          !anchor.cleared &&
          args.loadedMessageIds &&
          !args.loadedMessageIds.has(anchor.firstMemberId)
        ) {
          anchor = { visitKey: args.visitKey, generation: args.generation, cleared: true }
        }
        return
      }
      if (!args.isExposed || !args.hasDrawnSlots) {
        return
      }
      const firstMember = args.structureRows.find(
        (row) =>
          row.journalPosition !== undefined &&
          (!args.loadedMessageIds || args.loadedMessageIds.has(row.id))
      )
      if (!firstMember?.journalPosition) {
        return
      }
      let openingTailSeq: number | undefined
      let openingTailIndex: number | undefined
      if (args.readCurrent === false) {
        for (let i = args.structureRows.length - 1; i >= 0; i -= 1) {
          const pos = args.structureRows[i]!.journalPosition
          if (pos) {
            openingTailSeq = pos.sequence
            openingTailIndex = pos.index
            break
          }
        }
      }
      anchor = {
        visitKey: args.visitKey,
        generation: args.generation,
        frozenFoldBoundarySeq: firstMember.journalPosition.sequence,
        firstMemberId: firstMember.id,
        paintedPartialTurnKey: args.partialTurnKey,
        openingTailSeq,
        openingTailIndex
      }
    }
  }
}
