import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { useDeleteOrcaChat } from '@/lib/agent-session/chat-deletion/orca-chat-delete'
import { cancelPendingBotThreadOpen } from '@/lib/agent-session/open/bot-thread-open-lifecycle'
import { watchChatOpenIntent } from '@/lib/agent-session/open/chat-open-intent'
import {
  useConfirmationDialog,
  type ConfirmationDialogContextValue
} from '@/lib/confirmation/confirmation-dialog-context'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getVisibleSidebarHostIdSet } from '#shared/sidebar-list/hosts/host-filtering'
import { getActiveSidebarWorkspaceId } from '#shared/workspace/identity/workspace-scope'
import { startThread } from '../threads/start-thread'
import { deleteStandaloneChatFolder } from './standalone-chat-delete'
import { createStandaloneChatOpenDeps, executeStandaloneChatOpen } from './standalone-chat-open'
import {
  resolveNewStandaloneChatHostId,
  resolveStandaloneChatActionTarget
} from './standalone-chat-routing'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'

export type StandaloneSidebarChatActions = {
  readonly creating: boolean
  readonly openChat: (chat: StandaloneSidebarChat) => Promise<void>
  readonly createChat: () => Promise<void>
  readonly renameChat: (chat: StandaloneSidebarChat, nextTitle: string) => Promise<boolean>
  readonly togglePinChat: (chat: StandaloneSidebarChat) => Promise<void>
  readonly toggleArchiveChat: (chat: StandaloneSidebarChat) => Promise<void>
  readonly deleteChat: (chat: StandaloneSidebarChat) => Promise<void>
}

function clearActiveIfArchivedChat(
  workspaceKey: string,
  hostId: StandaloneSidebarChat['hostId']
): void {
  const current = useAppStore.getState()
  const activeWorkspace = getActiveSidebarWorkspaceId(
    current.activeWorkspaceKey,
    current.activeWorktreeId
  )
  if (
    activeWorkspace === workspaceKey &&
    (!current.activeWorkspaceExecutionHostId || current.activeWorkspaceExecutionHostId === hostId)
  ) {
    appStoreActions.setActiveWorktree(null)
  }
}

async function launchStandaloneChat({
  controller,
  projectlessHostId,
  createErrorMessage,
  onSettled
}: {
  controller: AbortController
  projectlessHostId: StandaloneSidebarChat['hostId'] | undefined
  createErrorMessage: string
  onSettled: () => void
}): Promise<void> {
  const intent = watchChatOpenIntent()
  try {
    await startThread(
      null,
      () => controller.signal.aborted || intent.moved(),
      projectlessHostId ? { projectlessHostId } : {}
    )
  } catch (error) {
    if (!controller.signal.aborted && !intent.moved()) {
      toast.error(error instanceof Error ? error.message : createErrorMessage)
    }
  } finally {
    intent.stop()
    onSettled()
  }
}

async function renameStandaloneChat(
  chat: StandaloneSidebarChat,
  nextTitle: string,
  t: Translate
): Promise<boolean> {
  const trimmed = nextTitle.trim()
  if (!trimmed || trimmed === chat.title) {
    return false
  }
  const target = resolveStandaloneChatActionTarget(chat)
  if (target.kind === 'shared-home-tab') {
    appStoreActions.setTabCustomTitle(target.tabId, trimmed)
    return true
  }
  const saved = await appStoreActions.updateFolderWorkspace(
    target.folderWorkspaceId,
    { name: trimmed, pendingFirstAgentMessageRename: false },
    { executionHostId: target.hostId }
  )
  if (!saved) {
    toast.error(t('sidebar.standaloneChats.renameError', 'Could not rename this chat.'))
    return false
  }
  if (target.tabId) {
    appStoreActions.setTabCustomTitle(target.tabId, trimmed)
  }
  return true
}

async function togglePinStandaloneChat(chat: StandaloneSidebarChat, t: Translate): Promise<void> {
  const target = resolveStandaloneChatActionTarget(chat)
  if (!target.canPin) {
    return
  }
  const saved = await appStoreActions.updateFolderWorkspace(
    target.folderWorkspaceId,
    { isPinned: !chat.isPinned },
    { executionHostId: target.hostId }
  )
  if (!saved) {
    toast.error(t('sidebar.standaloneChats.updateError', 'Could not update this chat.'))
  }
}

async function toggleArchiveStandaloneChat(
  chat: StandaloneSidebarChat,
  t: Translate
): Promise<void> {
  const target = resolveStandaloneChatActionTarget(chat)
  if (!target.canArchive) {
    return
  }
  const nextArchived = !chat.isArchived
  const saved = await appStoreActions.updateFolderWorkspace(
    target.folderWorkspaceId,
    { isArchived: nextArchived },
    { executionHostId: target.hostId }
  )
  if (!saved) {
    toast.error(
      nextArchived
        ? t('sidebar.standaloneChats.archiveError', 'Could not archive this chat.')
        : t('sidebar.standaloneChats.unarchiveError', 'Could not restore this chat.')
    )
    return
  }
  if (nextArchived) {
    clearActiveIfArchivedChat(target.workspaceKey, target.hostId)
  }
}

async function deleteStandaloneChat({
  chat,
  confirm,
  deleteOrcaChat,
  t
}: {
  chat: StandaloneSidebarChat
  confirm: ConfirmationDialogContextValue
  deleteOrcaChat: ReturnType<typeof useDeleteOrcaChat>
  t: Translate
}): Promise<void> {
  const target = resolveStandaloneChatActionTarget(chat)
  if (target.kind === 'shared-home-tab') {
    await deleteOrcaChat({ hostId: target.hostId, sessionId: target.sessionId })
    return
  }
  await deleteStandaloneChatFolder({ chat, confirm, t })
}

export function useStandaloneChatActions({
  collapsed,
  toggleCollapsed,
  onOpenChat
}: {
  collapsed: boolean
  toggleCollapsed: () => void
  onOpenChat: () => void
}): StandaloneSidebarChatActions {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const deleteOrcaChat = useDeleteOrcaChat()
  const [creating, setCreating] = useState(false)
  const createAbortRef = useRef<AbortController | null>(null)
  const reopenAbortRef = useRef<AbortController | null>(null)
  const profileId = useAppStoreKey('activeOrcaProfileId')

  useEffect(
    () => () => {
      createAbortRef.current?.abort()
      createAbortRef.current = null
      reopenAbortRef.current?.abort()
      reopenAbortRef.current = null
    },
    [profileId]
  )

  const openChat = useCallback(
    (chat: StandaloneSidebarChat) => {
      reopenAbortRef.current?.abort()
      return executeStandaloneChatOpen({
        chat,
        onOpenChat,
        confirm,
        t,
        deps: createStandaloneChatOpenDeps(reopenAbortRef)
      })
    },
    [confirm, onOpenChat, t]
  )

  const createChat = useCallback(async (): Promise<void> => {
    if (createAbortRef.current) {
      return
    }
    reopenAbortRef.current?.abort()
    const controller = new AbortController()
    createAbortRef.current = controller
    setCreating(true)
    if (collapsed) {
      toggleCollapsed()
    }
    onOpenChat()
    cancelPendingBotThreadOpen()
    const state = useAppStore.getState()
    const visibleHostIds = getVisibleSidebarHostIdSet(
      state.visibleWorkspaceHostIds,
      state.workspaceHostScope
    )
    const projectlessHostId = resolveNewStandaloneChatHostId(visibleHostIds)
    await launchStandaloneChat({
      controller,
      projectlessHostId,
      createErrorMessage: t('sidebar.standaloneChats.createError', 'Could not start a new chat.'),
      onSettled: () => {
        if (createAbortRef.current === controller) {
          createAbortRef.current = null
          setCreating(false)
        }
      }
    })
  }, [collapsed, onOpenChat, t, toggleCollapsed])

  const renameChat = useCallback(
    (chat: StandaloneSidebarChat, nextTitle: string) => renameStandaloneChat(chat, nextTitle, t),
    [t]
  )

  const togglePinChat = useCallback(
    (chat: StandaloneSidebarChat) => togglePinStandaloneChat(chat, t),
    [t]
  )

  const toggleArchiveChat = useCallback(
    (chat: StandaloneSidebarChat) => toggleArchiveStandaloneChat(chat, t),
    [t]
  )

  const deleteChat = useCallback(
    (chat: StandaloneSidebarChat) => deleteStandaloneChat({ chat, confirm, deleteOrcaChat, t }),
    [confirm, deleteOrcaChat, t]
  )

  return useMemo(
    () => ({
      creating,
      openChat,
      createChat,
      renameChat,
      togglePinChat,
      toggleArchiveChat,
      deleteChat
    }),
    [creating, openChat, createChat, renameChat, togglePinChat, toggleArchiveChat, deleteChat]
  )
}
