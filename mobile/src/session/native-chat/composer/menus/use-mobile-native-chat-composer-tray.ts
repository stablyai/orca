import { createElement, Fragment, useMemo, useState, type ReactNode, type RefObject } from 'react'
import type { TextInputInstance } from 'react-native'
import { MobileNativeChatLiveRail } from '../../input/live-rail/MobileNativeChatLiveRail'
import {
  useMobileWorkerDockOwner,
  type MobileWorkerDockOwner
} from '../../input/tasks/use-mobile-worker-dock-actions'
import type { WorkerDockEntry } from '../../../../../../src/shared/orchestration/dock/worker-dock'
import type { MobileWorkerApproval } from '../../input/prompts/use-mobile-worker-approvals'
import type { NativeChatTaskList } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list'
import {
  MobileNativeChatQueuedMessages,
  mobileNativeChatChordHeadId,
  type MobileNativeChatQueuedMessagesProps
} from '../../input/queued-messages/MobileNativeChatQueuedMessages'
import type { MobileStructuredBackgroundTasks } from '../../input/tasks/use-mobile-structured-background-tasks'
import { useMobileNativeChatQueuedEditFocus } from '../../input/queued-messages/use-mobile-native-chat-queued-edit-focus'
import { createMobileQueuedHeadLight } from '../../input/queued-messages/mobile-queued-head-light'
import {
  createMobileQueuedCardActionStore,
  useMobileQueuedCardActions
} from '../../input/queued-messages/mobile-queued-card-actions'

/** The head queued card as an empty Cmd/Ctrl+Enter reaches it. */
export type MobileNativeChatSteerHead = {
  /** Whether the chord would press it now, read from the rendered queue. */
  steers: (offersChoice: boolean) => boolean
  /** Runs its own Steer or Send; false where that press is unavailable. */
  run: (offersChoice: boolean) => boolean
  /** Lights it while the composer previews sending it. */
  light: (lit: boolean) => void
  /** Sending mid-turn cancels the running turn first. */
  interrupts: boolean
}

export type MobileNativeChatComposerTray = {
  content?: ReactNode
  /** Names the queued messages in `content`, so the dock moves when they change. */
  queueKey?: string
  composerInputRef?: RefObject<TextInputInstance | null>
  steerHead?: MobileNativeChatSteerHead
}

export type ComposerTrayProps = {
  composerTray?: MobileNativeChatComposerTray
}

// Reuse the empty tray so its default cannot trigger rerenders.
export const NO_COMPOSER_TRAY: MobileNativeChatComposerTray = {}

export function useMobileNativeChatComposerTray({
  queued,
  taskList,
  backgroundTasks,
  workerDock,
  workerApprovals,
  workerDockOwner
}: {
  queued: MobileNativeChatQueuedMessagesProps & {
    /** One card list per conversation: a pending action in one never disables another's. */
    sessionKey: string
  }
  taskList: NativeChatTaskList | null
  backgroundTasks: MobileStructuredBackgroundTasks | null
  workerDock: readonly WorkerDockEntry[]
  /** Open worker approvals, which mark their workers in the strip as waiting on you. */
  workerApprovals: readonly MobileWorkerApproval[]
  /** The chat and host its Workers sheet moves and starts workers on. */
  workerDockOwner?: {
    source: Pick<MobileWorkerDockOwner, 'client' | 'sessionId'> | null
    onToast: MobileWorkerDockOwner['onToast']
  }
}): MobileNativeChatComposerTray {
  const dockOwner = useMobileWorkerDockOwner(
    workerDockOwner?.source ?? null,
    workerDockOwner?.onToast
  )
  const { composerInputRef, editQueuedMessage } = useMobileNativeChatQueuedEditFocus(queued.onEdit)
  // Held here, not in the list, so a chat switch mid-preview mounts the new list already lit.
  const [headLight] = useState(createMobileQueuedHeadLight)
  const [actionStore] = useState(createMobileQueuedCardActionStore)
  const {
    cards,
    onSend,
    sendAll,
    onDelete,
    onClearAll,
    clearIds,
    editor,
    onMove,
    pause,
    onResume,
    limitHolds,
    sessionKey,
    steerHeld,
    agentWorking,
    steerInterrupts
  } = queued
  const actions = useMobileQueuedCardActions(actionStore, sessionKey)
  return useMemo(
    () => ({
      content: createElement(
        Fragment,
        null,
        // Everything that runs past the turn, in one rail: the plan, background tasks and workers.
        createElement(MobileNativeChatLiveRail, {
          key: `${backgroundTasks?.sessionKey ?? sessionKey}:live-rail`,
          taskList,
          backgroundTasks,
          workerDock,
          workerApprovals,
          workerDockOwner: dockOwner
        }),
        createElement(MobileNativeChatQueuedMessages, {
          key: sessionKey,
          actions,
          cards,
          onSend,
          sendAll,
          onDelete,
          onClearAll,
          clearIds,
          onEdit: editQueuedMessage,
          editor,
          onMove,
          pause,
          onResume,
          limitHolds,
          steerHeld,
          headLight,
          agentWorking,
          steerInterrupts
        })
      ),
      queueKey: [pause ? 'paused' : '', ...(cards ?? []).map((card) => card.messageId)].join(' '),
      composerInputRef,
      steerHead: {
        steers: (offersChoice: boolean) => {
          const head = mobileNativeChatChordHeadId(
            { cards, steerHeld, agentWorking, steerInterrupts, editor },
            offersChoice
          )
          // A card whose own action is on its way would refuse the press, as desktop hides it then.
          return head !== null && !actions.busyIds.has(head)
        },
        run: (offersChoice: boolean) => {
          const head = mobileNativeChatChordHeadId(
            { cards, steerHeld, agentWorking, steerInterrupts, editor },
            offersChoice
          )
          return head !== null && actions.run(head, onSend)
        },
        light: headLight.set,
        interrupts: agentWorking === true && steerInterrupts === true
      }
    }),
    [
      taskList,
      backgroundTasks,
      workerDock,
      workerApprovals,
      dockOwner,
      cards,
      sendAll,
      composerInputRef,
      editQueuedMessage,
      editor,
      onMove,
      onDelete,
      onClearAll,
      clearIds,
      onResume,
      onSend,
      pause,
      limitHolds,
      sessionKey,
      steerHeld,
      headLight,
      actions,
      agentWorking,
      steerInterrupts
    ]
  )
}
