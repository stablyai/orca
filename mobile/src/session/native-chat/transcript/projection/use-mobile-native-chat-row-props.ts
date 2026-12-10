import type {
  NativeChatMessage,
  NativeChatToolCallBlock
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTaskListPredecessors } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { isActionableStructuredAgentSessionPrompt } from '../../../../../../src/shared/agent-session/view/structured-agent-session-live-turn'
import { nativeChatRowOffersRewind } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-rewind-eligibility'
import type { MobileNativeChatEffectPlace } from './mobile-native-chat-turn-effects'
import type { MobileNativeChatTurnSummary } from '../turn-state/mobile-native-chat-turn-summary'
import type { NativeChatTurnStatus } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-status'
import type { NativeChatTurnDiff } from '../../../../../../src/shared/native-chat/tools/native-chat-turn-diffs'
import type { NativeChatActivityJoin } from '../../../../../../src/shared/native-chat/transcript/events/native-chat-activity-rows'
import { nativeChatReasoningDisclosureKey } from '../../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'

export type MobileNativeChatTurnRow = {
  turnDiff?: NativeChatTurnDiff
  turnEffects?: readonly NativeChatMessage[]
  effectPlace?: MobileNativeChatEffectPlace
  turnStatus: NativeChatTurnStatus | null
  /** What the turn did, for its settled line. */
  turnSummary?: MobileNativeChatTurnSummary
  turnStatusAbove?: boolean
  /** Between the row's words and its steps. */
  turnStatusWithin?: boolean
  turnExpanded: boolean
  turnKey?: string
  /** The row is the user message its turn starts from, whether or not the turn folds. */
  opensTurn?: true
  /** An automation's row opened the turn. */
  inAutomationTurn?: true
  /** The turn said something or did something others see. */
  inActingTurn?: true
  activeTurnIsWorking: boolean
  /** Not a settled turn's last words, so its copy and ⋯ stay off. */
  withoutMeta: boolean
  trailingRun: boolean
  workRun?: readonly NativeChatMessage[]
  joinsWorkRun?: boolean
  /** The space above the row, from what the drawn row before it ends on. */
  rowGap?: number
  /** The space between the row's turn line and the rest of it. */
  turnStatusGap?: number
  foldedAway?: boolean
  /** A step of a turn that ended while the reader was up in it: it folds once they leave. */
  keptOpen?: true
  hasReceipt?: boolean
  openReasoning?: ReadonlySet<string>
  mayStillGrow: boolean
  reasoningIsLive: boolean
  reasoningExpanded: boolean
  onToggleReasoning: (key: string) => void
  // Hold expanded user messages above recycled rows so scrolling away cannot collapse them.
  userMessageOpen: boolean
  onToggleUserMessage: (messageId: string) => void
}

/** The message and its derived render inputs share one reuse boundary. */
export type MobileNativeChatRowProps = Omit<MobileNativeChatTurnRow, 'opensTurn' | 'hasReceipt'> & {
  message: NativeChatMessage
  rowKey: string
  previousTodoWrite: NativeChatToolCallBlock | undefined
  previousUpdatePlan: NativeChatToolCallBlock | undefined
  unsentNotice: string | undefined
  /** The unsent notice is one only a newer Orca on the chat's computer fixes. */
  unsentHostUpdate: boolean
  receipt: NativeChatResolvedPrompt | undefined
  awaiting: boolean
  runOwner: string | undefined
  rewindable?: true
}

/** The per-chat lookups a row's props are read from. */
export type MobileNativeChatRowLookups = {
  resolveTurnRow: (index: number, message: NativeChatMessage) => MobileNativeChatTurnRow
  /** The row's place on the page, kept while older messages join it. */
  rowKeyOf: (message: NativeChatMessage) => string
  runOwners: ReadonlyMap<string, string>
  /** The last plan each task-list tool wrote before each row, by row id. */
  taskListPredecessors: ReadonlyMap<string, NativeChatTaskListPredecessors>
  unsentNotices: ReadonlyMap<string, string>
  unsentHostUpdates: ReadonlySet<string>
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
}

/** The sheet's own disclosure state, shared by its rows and scoped to the shown child. */
export type MobileNativeChatSheetDisclosures = {
  openReasoning: ReadonlySet<string>
  onToggleReasoning: (key: string) => void
  openUserMessages: ReadonlySet<string>
  onToggleUserMessage: (messageId: string) => void
}

/** Which sheet row is the child's live frontier while it still works. */
export type MobileNativeChatSheetLive = {
  activeTurnIsWorking: boolean
  trailingRun: boolean
  mayStillGrow: boolean
}

/** A sheet row's props: no turn folding, no rewind — the child's own rows as they landed. */
export function mobileNativeChatSheetRowProps(
  index: number,
  message: NativeChatMessage,
  lookups: Pick<
    MobileNativeChatRowLookups,
    'rowKeyOf' | 'taskListPredecessors' | 'receipts' | 'actionablePromptIds'
  >,
  sheet: { disclosures: MobileNativeChatSheetDisclosures; live: MobileNativeChatSheetLive }
): MobileNativeChatRowProps {
  const predecessors = lookups.taskListPredecessors.get(message.id)
  return {
    message,
    rowKey: lookups.rowKeyOf(message),
    previousTodoWrite: predecessors?.todowrite,
    previousUpdatePlan: predecessors?.update_plan,
    unsentNotice: undefined,
    unsentHostUpdate: false,
    receipt: lookups.receipts?.get(message.id),
    awaiting: isActionableStructuredAgentSessionPrompt(message.id, lookups.actionablePromptIds),
    runOwner: undefined,
    turnStatus: null,
    turnExpanded: false,
    activeTurnIsWorking: sheet.live.activeTurnIsWorking,
    trailingRun: sheet.live.trailingRun,
    mayStillGrow: sheet.live.mayStillGrow,
    // The sheet has no live line to draw a live reasoning row, so it would vanish.
    reasoningIsLive: false,
    reasoningExpanded:
      message.role === 'reasoning' &&
      sheet.disclosures.openReasoning.has(nativeChatReasoningDisclosureKey(message.id)),
    onToggleReasoning: sheet.disclosures.onToggleReasoning,
    userMessageOpen: message.role === 'user' && sheet.disclosures.openUserMessages.has(message.id),
    onToggleUserMessage: sheet.disclosures.onToggleUserMessage
  }
}

/** One row's props: its turn's, plus what the chat's lookups hold for it. */
export function resolveMobileNativeChatRowProps(
  index: number,
  message: NativeChatMessage,
  lookups: MobileNativeChatRowLookups
): MobileNativeChatRowProps {
  const predecessors = lookups.taskListPredecessors.get(message.id)
  const { opensTurn, hasReceipt: _hasReceipt, ...turn } = lookups.resolveTurnRow(index, message)
  const unsentNotice = message.unsent ? lookups.unsentNotices.get(message.id) : undefined
  // The phone nests no subagent sections; the chat's eligible ids still exclude other chats' rows.
  const rewindable = nativeChatRowOffersRewind(
    message,
    { depth: 0, turnKey: opensTurn ? message.id : undefined },
    unsentNotice !== undefined
  )
  return {
    message,
    rowKey: lookups.rowKeyOf(message),
    // The calls, not the record: a rebuilt record would defeat the row's memo.
    previousTodoWrite: predecessors?.todowrite,
    previousUpdatePlan: predecessors?.update_plan,
    unsentNotice,
    unsentHostUpdate: unsentNotice !== undefined && lookups.unsentHostUpdates.has(message.id),
    receipt: lookups.receipts?.get(message.id),
    awaiting: isActionableStructuredAgentSessionPrompt(message.id, lookups.actionablePromptIds),
    ...turn,
    runOwner: lookups.runOwners.get(message.id),
    ...(rewindable ? { rewindable: true as const } : {})
  }
}
