import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatTaskListPredecessors } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import {
  mobileNativeChatSheetRowProps,
  type MobileNativeChatRowLookups,
  type MobileNativeChatRowProps
} from '../projection/use-mobile-native-chat-row-props'

/** One child's sheet rows, with each row's last-plan-writes lookup from the child's own stream. */
export function mobileNativeChatSubagentSheetProps(
  projected: readonly NativeChatMessage[],
  prompts: Pick<MobileNativeChatRowLookups, 'receipts' | 'actionablePromptIds'>
): readonly MobileNativeChatRowProps[] {
  const predecessors = nativeChatTaskListPredecessors(projected)
  return projected.map((message, index) =>
    mobileNativeChatSheetRowProps(index, message, {
      rowKeyOf: (row) => row.id,
      taskListPredecessors: predecessors,
      receipts: prompts.receipts,
      actionablePromptIds: prompts.actionablePromptIds
    })
  )
}
