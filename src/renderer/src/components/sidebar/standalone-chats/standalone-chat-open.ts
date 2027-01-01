import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import { activateStructuredAgentSessionTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/folder-workspace-activation'
import {
  captureWorkspaceSelection,
  isWorkspaceSelected
} from '@/lib/workspace/ownership/active-workspace-host'
import { structuredAgentSessionTargetForHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { createThreadOwnerChangeCheck } from '../threads/start-thread'
import type { SavedThread } from '../threads/thread-record'
import { resolveStandaloneChatActionTarget } from './standalone-chat-routing'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'

const loadReopener = () => import('../threads/reopen-thread')

let activeOpenController: AbortController | null = null

export function abortPendingStandaloneChatOpen(): void {
  activeOpenController?.abort()
  activeOpenController = null
}

function beginSharedStandaloneChatOpenController(): AbortController {
  activeOpenController?.abort()
  const controller = new AbortController()
  activeOpenController = controller
  return controller
}

function clearSharedStandaloneChatOpenController(controller: AbortController): void {
  if (activeOpenController === controller) {
    activeOpenController = null
  }
}

type NavigationIntentWatch = {
  readonly moved: () => boolean
  readonly stop: () => void
}

export type StandaloneChatOpenDeps = {
  readonly unarchiveFolder: (folderWorkspaceId: string, hostId: ExecutionHostId) => Promise<boolean>
  readonly activateFolder: (
    folderWorkspaceId: string,
    hostId: ExecutionHostId
  ) => { readonly opened: true } | { readonly refused: { readonly failureNotified?: boolean } }
  readonly activateTab: (args: {
    worktreeId: string
    tabId: string
    sessionId: string
    hostId: ExecutionHostId
  }) => void
  readonly acknowledgeUnread: (paneKey: string) => void
  readonly isOwnerStale: (hostId: ExecutionHostId) => () => boolean
  readonly watchNavigationIntent: () => NavigationIntentWatch
  readonly cancelPendingBotOpen: () => void
  readonly reopenSavedThread: (
    saved: SavedThread,
    cancelled: () => boolean,
    signal: AbortSignal,
    confirm: ConfirmationDialogContextValue,
    outerIntent: NavigationIntentWatch
  ) => Promise<void>
  readonly notifyError: (message: string) => void
  readonly beginOpenController: () => AbortController
  readonly clearOpenController: (controller: AbortController) => void
}

export async function executeStandaloneChatOpen({
  chat,
  onOpenChat,
  confirm,
  t,
  deps
}: {
  chat: StandaloneSidebarChat
  onOpenChat: () => void
  confirm: ConfirmationDialogContextValue
  t: Translate
  deps: StandaloneChatOpenDeps
}): Promise<void> {
  const target = resolveStandaloneChatActionTarget(chat)
  const controller = deps.beginOpenController()
  const stale = deps.isOwnerStale(target.hostId)
  const intent = deps.watchNavigationIntent()
  const abortedOrStale = (): boolean => controller.signal.aborted || stale()
  const superseded = (): boolean => abortedOrStale() || intent.moved()
  onOpenChat()
  try {
    if (chat.isArchived && target.canArchive) {
      if (stale()) {
        deps.notifyError(
          t('threads.hostPending', 'Wait for Orca to verify this host, then try again.')
        )
        return
      }
      const restored = await deps.unarchiveFolder(target.folderWorkspaceId, target.hostId)
      if (superseded()) {
        return
      }
      if (!restored) {
        deps.notifyError(
          t('sidebar.standaloneChats.unarchiveError', 'Could not restore this chat.')
        )
        return
      }
    }
    if (target.kind === 'folder' && !chat.isOpen && target.reopenableThread) {
      if (stale()) {
        deps.notifyError(
          t('threads.hostPending', 'Wait for Orca to verify this host, then try again.')
        )
        return
      }
      if (superseded()) {
        return
      }
      deps.cancelPendingBotOpen()
      let handedOff = false
      const handoffIntent: NavigationIntentWatch = {
        moved: () => intent.moved(),
        stop: () => {
          handedOff = true
          intent.stop()
        }
      }
      try {
        await deps.reopenSavedThread(
          target.reopenableThread,
          abortedOrStale,
          controller.signal,
          confirm,
          handoffIntent
        )
      } catch (error) {
        if (!(handedOff ? abortedOrStale() : superseded())) {
          deps.notifyError(
            error instanceof Error
              ? error.message
              : t('threads.reopenError', 'Could not reopen thread')
          )
        }
      }
      return
    }
    if (superseded()) {
      return
    }
    const outcome = deps.activateFolder(target.folderWorkspaceId, target.hostId)
    if (!('opened' in outcome)) {
      if (!outcome.refused.failureNotified) {
        deps.notifyError(t('sidebar.standaloneChats.openError', 'Could not open this chat.'))
      }
      return
    }
    if (target.tabId && target.sessionId) {
      deps.activateTab({
        worktreeId: target.workspaceKey,
        tabId: target.tabId,
        sessionId: target.sessionId,
        hostId: target.hostId
      })
    }
    if (chat.unread && chat.paneKey) {
      deps.acknowledgeUnread(chat.paneKey)
    }
  } finally {
    intent.stop()
    deps.clearOpenController(controller)
  }
}

async function reopenThreadFromStore(
  saved: SavedThread,
  cancelled: () => boolean,
  signal: AbortSignal,
  confirm: ConfirmationDialogContextValue,
  outerIntent: NavigationIntentWatch
): Promise<void> {
  const initial = useAppStore.getState()
  const selection = captureWorkspaceSelection(initial)
  const frontTabId = selectFrontTab(initial)?.id
  const { reopenThread } = await loadReopener()
  if (
    cancelled() ||
    outerIntent.moved() ||
    selectFrontTab(useAppStore.getState())?.id !== frontTabId
  ) {
    return
  }
  // Hand off navigation-intent tracking before reopenThread starts its own watchChatOpenIntent().
  outerIntent.stop()
  try {
    await reopenThread(saved, cancelled, signal, confirm)
  } catch (error) {
    if (!cancelled() && isWorkspaceSelected(useAppStore.getState(), selection)) {
      throw error
    }
  }
}

export function createStandaloneChatOpenDeps(): StandaloneChatOpenDeps {
  return {
    unarchiveFolder: (folderWorkspaceId, hostId) =>
      appStoreActions.updateFolderWorkspace(
        folderWorkspaceId,
        { isArchived: false },
        { executionHostId: hostId }
      ),
    activateFolder: (folderWorkspaceId, hostId) => {
      const outcome = activateAndRevealFolderWorkspaceWithOutcome(folderWorkspaceId, {
        executionHostId: hostId,
        revealInSidebar: false
      })
      return 'opened' in outcome ? { opened: true } : outcome
    },
    activateTab: ({ worktreeId, tabId, sessionId, hostId }) => {
      activateStructuredAgentSessionTab({
        worktreeId,
        tabId,
        sessionId,
        target: structuredAgentSessionTargetForHost(hostId) ?? undefined
      })
    },
    acknowledgeUnread: (paneKey) => {
      appStoreActions.acknowledgeAgents([paneKey], undefined, 'explicit')
    },
    isOwnerStale: createThreadOwnerChangeCheck,
    watchNavigationIntent: watchChatOpenIntent,
    cancelPendingBotOpen: cancelPendingBotThreadOpen,
    reopenSavedThread: reopenThreadFromStore,
    notifyError: (message) => {
      toast.error(message)
    },
    beginOpenController: beginSharedStandaloneChatOpenController,
    clearOpenController: clearSharedStandaloneChatOpenController
  }
}
