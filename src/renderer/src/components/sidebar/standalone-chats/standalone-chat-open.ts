import type React from 'react'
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

type StandaloneChatOpenDeps = {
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
  readonly cancelPendingBotOpen: () => void
  readonly reopenSavedThread: (
    saved: SavedThread,
    cancelled: () => boolean,
    signal: AbortSignal,
    confirm: ConfirmationDialogContextValue
  ) => Promise<void>
  readonly notifyError: (message: string) => void
  readonly beginReopenController: () => AbortController
  readonly clearReopenController: (controller: AbortController) => void
}

async function reopenSavedStandaloneChat({
  saved,
  confirm,
  t,
  deps
}: {
  saved: SavedThread
  confirm: ConfirmationDialogContextValue
  t: Translate
  deps: StandaloneChatOpenDeps
}): Promise<void> {
  const stale = deps.isOwnerStale(saved.host)
  if (stale()) {
    deps.notifyError(t('threads.hostPending', 'Wait for Orca to verify this host, then try again.'))
    return
  }
  deps.cancelPendingBotOpen()
  const controller = deps.beginReopenController()
  const cancelled = () => controller.signal.aborted || stale()
  try {
    await deps.reopenSavedThread(saved, cancelled, controller.signal, confirm)
  } catch (error) {
    if (!cancelled()) {
      deps.notifyError(
        error instanceof Error ? error.message : t('threads.reopenError', 'Could not reopen thread')
      )
    }
  } finally {
    deps.clearReopenController(controller)
  }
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
  onOpenChat()
  if (chat.isArchived && target.canArchive) {
    const restored = await deps.unarchiveFolder(target.folderWorkspaceId, target.hostId)
    if (!restored) {
      deps.notifyError(t('sidebar.standaloneChats.unarchiveError', 'Could not restore this chat.'))
      return
    }
  }
  if (target.kind === 'folder' && !chat.isOpen && target.reopenableThread) {
    await reopenSavedStandaloneChat({ saved: target.reopenableThread, confirm, t, deps })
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
}

async function reopenThreadFromStore(
  saved: SavedThread,
  cancelled: () => boolean,
  signal: AbortSignal,
  confirm: ConfirmationDialogContextValue
): Promise<void> {
  const intent = watchChatOpenIntent()
  const initial = useAppStore.getState()
  const selection = captureWorkspaceSelection(initial)
  const frontTabId = selectFrontTab(initial)?.id
  try {
    const { reopenThread } = await loadReopener()
    if (
      cancelled() ||
      intent.moved() ||
      selectFrontTab(useAppStore.getState())?.id !== frontTabId
    ) {
      return
    }
    await reopenThread(saved, cancelled, signal, confirm)
  } catch (error) {
    if (!cancelled() && isWorkspaceSelected(useAppStore.getState(), selection)) {
      throw error
    }
  } finally {
    intent.stop()
  }
}

export function createStandaloneChatOpenDeps(
  reopenAbortRef: React.MutableRefObject<AbortController | null>
): StandaloneChatOpenDeps {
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
    cancelPendingBotOpen: cancelPendingBotThreadOpen,
    reopenSavedThread: reopenThreadFromStore,
    notifyError: (message) => {
      toast.error(message)
    },
    beginReopenController: () => {
      reopenAbortRef.current?.abort()
      const controller = new AbortController()
      reopenAbortRef.current = controller
      return controller
    },
    clearReopenController: (controller) => {
      if (reopenAbortRef.current === controller) {
        reopenAbortRef.current = null
      }
    }
  }
}
