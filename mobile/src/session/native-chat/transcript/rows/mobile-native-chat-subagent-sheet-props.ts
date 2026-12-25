import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { nativeChatTaskListPredecessors } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import {
  nativeChatRowRendersProse,
  nativeChatRowSpeaksOrActs
} from '../../../../../../src/shared/native-chat/transcript/folding/native-chat-trailing-run'
import {
  mobileNativeChatSheetRowProps,
  type MobileNativeChatRowLookups,
  type MobileNativeChatRowProps,
  type MobileNativeChatSheetDisclosures
} from '../projection/use-mobile-native-chat-row-props'
import { mobileNativeChatReplyActionIndices } from '../turn-state/mobile-native-chat-reply-actions'

const NO_RECEIPTS: ReadonlyMap<string, NativeChatResolvedPrompt> = new Map()

/** One child's sheet rows, with each row's last-plan-writes lookup from the child's own stream and its live flags while the child works. */
export function mobileNativeChatSubagentSheetProps(
  projected: readonly NativeChatMessage[],
  prompts: Pick<MobileNativeChatRowLookups, 'receipts' | 'actionablePromptIds'>,
  child: { working: boolean; disclosures: MobileNativeChatSheetDisclosures }
): readonly MobileNativeChatRowProps[] {
  const predecessors = nativeChatTaskListPredecessors(projected)
  const receipts = prompts.receipts ?? NO_RECEIPTS
  // The same frontier the chat's trailing run uses: the last row that speaks or acts.
  const trailingIndex = projected.findLastIndex((row) =>
    nativeChatRowSpeaksOrActs(row, nativeChatRowRendersProse(row), receipts)
  )
  const latestAssistantIndex = projected.findLastIndex((row) => row.role === 'assistant')
  const inLiveWork = (index: number): boolean =>
    child.working && trailingIndex !== -1 && index >= trailingIndex
  const replyActions = mobileNativeChatReplyActionIndices(projected, [], () => child.working)
  return projected.map((message, index) =>
    mobileNativeChatSheetRowProps(
      index,
      message,
      {
        rowKeyOf: (row) => row.id,
        taskListPredecessors: predecessors,
        receipts: prompts.receipts,
        actionablePromptIds: prompts.actionablePromptIds
      },
      {
        disclosures: child.disclosures,
        live: {
          activeTurnIsWorking: inLiveWork(index),
          // The child is one turn: its last words carry copy and ⋯ once it settles, as a chat turn's do.
          withoutMeta: message.role === 'assistant' && !replyActions.has(index),
          trailingRun: child.working && index === trailingIndex,
          mayStillGrow: child.working && index === latestAssistantIndex
        }
      }
    )
  )
}
