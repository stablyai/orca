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
  const lastIndex = projected.length - 1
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
          activeTurnIsWorking: child.working && index >= trailingIndex,
          trailingRun: child.working && index === trailingIndex,
          mayStillGrow: child.working && index === latestAssistantIndex,
          reasoningIsLive: child.working && index === lastIndex && message.role === 'reasoning'
        }
      }
    )
  )
}
