import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import { useUsageLimitTimePassed } from '../../status/use-mobile-native-chat-usage-limit'
import type { MobileNativeChatController } from '../../mobile-native-chat-controller-contract'
import {
  useMobileNativeChatComposerTray,
  type MobileNativeChatComposerTray
} from './use-mobile-native-chat-composer-tray'

/** The tray above a chat's composer, from what its controller holds. */
export function useMobileNativeChatControllerTray(
  controller: MobileNativeChatController,
  taskList: NativeChatTaskList | null,
  onToast?: (message: string) => void
): MobileNativeChatComposerTray {
  const queued = controller.nativeChatQueued
  const limitedUntil = queued.cards[0]?.limitHeld
    ? controller.nativeChatUsageLimit?.waitsUntil
    : undefined
  const limitPassed = useUsageLimitTimePassed(limitedUntil, true)
  return useMobileNativeChatComposerTray({
    queued: {
      cards: queued.cards,
      onSend: queued.send,
      sendAll: queued.sendAll,
      onDelete: queued.delete,
      onClearAll: queued.clear,
      clearIds: queued.clearIds,
      onEdit: queued.edit,
      editor: queued.editor,
      onMove: queued.move,
      pause: queued.pause,
      onResume: queued.resume,
      sessionKey: queued.sessionKey,
      limitHolds: limitedUntil !== undefined && !limitPassed,
      // Hold steering while Stop ends the turn; use the session’s single display-status decision.
      steerHeld: controller.nativeChatTurnIndicator?.stopping === true,
      agentWorking: controller.nativeChatTurnActive,
      steerInterrupts: controller.nativeChatSteerInterrupts
    },
    taskList,
    backgroundTasks: controller.nativeChatBackgroundTasks,
    workerDock: controller.nativeChatWorkerDock,
    workerApprovals: controller.nativeChatWorkerApprovals.open,
    workerDockOwner: { source: controller.nativeChatItemSource ?? null, onToast }
  })
}
