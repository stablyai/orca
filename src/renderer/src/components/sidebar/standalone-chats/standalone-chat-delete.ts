import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import type { ConfirmationDialogContextValue } from '@/lib/confirmation/confirmation-dialog-context'
import { persistConfirmationSkipPreference } from '@/lib/confirmation/confirmation-skip-preference'
import {
  findFolderWorkspaceOwner,
  getExecutionHostIdForFolderWorkspace
} from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { useAppStore } from '@/store'
import { folderWorkspaceOwnerTarget } from '@/store/folder-workspaces/folder-workspace-routing'
import { areNativeChatComposerDraftsLoaded } from '@/store/native-chat/drafts/native-chat-composer-draft-listing'
import { waitForNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import type { FolderWorkspaceDeleteOptions } from '@/store/repos/repo-state'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { selectFolderWorkspaceOnHost } from '@/store/workspaces/catalog/folder-workspace-record-index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { deleteFolderWorkspaceUnlessUnsaved } from '../workspace-actions/deletion/folder-workspace-delete'
import {
  collectRemovalLostTexts,
  removalLostTextLines
} from '../workspace-actions/deletion/removal-lost-texts'
import {
  blockRemovalForUnsavedFiles,
  blockRemovalForUnsavedFilesInAnyWindow
} from '../workspace-actions/deletion/removal-unsaved-files'
import {
  requestThreadDelete,
  threadDeleteTargets,
  type ThreadDeleteTarget
} from '../workspace-actions/deletion/thread-workspace-delete'
import type { StandaloneSidebarChat } from './standalone-sidebar-chats'

const DRAFT_LOAD_TIMEOUT_MS = 2_000

type GuardedThreadDeleteOption = NonNullable<FolderWorkspaceDeleteOptions['threadDelete']>

type StandaloneChatDeleteDeps = {
  readonly selectFolder: (
    folderWorkspaceId: string,
    hostId: ExecutionHostId
  ) => FolderWorkspace | undefined
  readonly buildThreadDeleteTargets: typeof threadDeleteTargets
  readonly requestThreadDelete: typeof requestThreadDelete
  readonly isBlockedByUnsavedFiles: (target: WorktreePurgeTarget, name: string) => Promise<boolean>
  readonly isBlockedByUnsavedFilesSync: (target: WorktreePurgeTarget, name: string) => boolean
  readonly waitForChatDrafts: (timeoutMs: number) => Promise<unknown>
  readonly areChatDraftsLoaded: () => boolean
  readonly collectLostTexts: (
    target: WorktreePurgeTarget
  ) => ReturnType<typeof collectRemovalLostTexts>
  readonly skipDeleteConfirmEnabled: () => boolean
  readonly isTargetStillCurrent: (target: ThreadDeleteTarget) => boolean
  readonly deleteGuardedFolder: (
    folderWorkspaceId: string,
    hostId: ExecutionHostId,
    threadDelete: GuardedThreadDeleteOption
  ) => Promise<boolean | null>
  readonly persistSkipConfirm: () => void
  readonly notifyError: (message: string) => void
}

function isPinnedFolderStillCurrent(target: ThreadDeleteTarget): boolean {
  const state = useAppStore.getState()
  const row = findFolderWorkspaceOwner(state, target.folderWorkspaceId, target.executionHostId)
  const route = folderWorkspaceOwnerTarget(state, target.folderWorkspaceId, target.executionHostId)
  return (
    !target.ownerChanged() &&
    Boolean(row) &&
    Boolean(route) &&
    row?.folderPath === target.folderPath &&
    getExecutionHostIdForFolderWorkspace(
      state,
      target.folderWorkspaceId,
      target.executionHostId
    ) === target.executionHostId
  )
}

const DEFAULT_DELETE_DEPS: StandaloneChatDeleteDeps = {
  selectFolder: (folderWorkspaceId, hostId) =>
    selectFolderWorkspaceOnHost(useAppStore.getState(), folderWorkspaceId, hostId),
  buildThreadDeleteTargets: threadDeleteTargets,
  requestThreadDelete,
  isBlockedByUnsavedFiles: (target, name) =>
    blockRemovalForUnsavedFilesInAnyWindow(useAppStore.getState, [target], name, name),
  isBlockedByUnsavedFilesSync: (target, name) =>
    blockRemovalForUnsavedFiles(useAppStore.getState, [target], name),
  waitForChatDrafts: waitForNativeChatComposerDrafts,
  areChatDraftsLoaded: areNativeChatComposerDraftsLoaded,
  collectLostTexts: (target) => collectRemovalLostTexts(useAppStore.getState(), [target]),
  skipDeleteConfirmEnabled: () => useAppStore.getState().settings?.skipDeleteThreadConfirm === true,
  isTargetStillCurrent: isPinnedFolderStillCurrent,
  deleteGuardedFolder: (folderWorkspaceId, hostId, threadDelete) =>
    deleteFolderWorkspaceUnlessUnsaved(useAppStore.getState, folderWorkspaceId, hostId, {
      threadDelete
    }),
  persistSkipConfirm: () => persistConfirmationSkipPreference('skipDeleteThreadConfirm'),
  notifyError: (message) => {
    toast.error(message)
  }
}

async function promptFallbackFolderDelete({
  chat,
  confirm,
  t,
  deps,
  purgeTarget,
  allowDontAskAgain
}: {
  chat: StandaloneSidebarChat
  confirm: ConfirmationDialogContextValue
  t: Translate
  deps: StandaloneChatDeleteDeps
  purgeTarget: WorktreePurgeTarget
  allowDontAskAgain: boolean
}): Promise<boolean> {
  const lostLines = removalLostTextLines(deps.collectLostTexts(purgeTarget), t)
  const baseDescription = deps.areChatDraftsLoaded()
    ? t(
        'sidebar.standaloneChats.deleteDescription',
        'Closes open tabs and removes this standalone chat from the sidebar.'
      )
    : t(
        'threads.deleteWorkspaceUnknownDrafts',
        'Closes tabs, stops running tasks, and discards unsent messages. Saved sessions stay.'
      )
  const description = [baseDescription, ...lostLines].join(' ')
  return confirm({
    title: t('sidebar.standaloneChats.deleteTitle', 'Delete chat “{{title}}”?', {
      title: chat.title
    }),
    description,
    confirmLabel: t('common.delete', 'Delete'),
    confirmVariant: 'destructive',
    ...(allowDontAskAgain
      ? {
          dontAskAgain: {
            onConfirmed: deps.persistSkipConfirm
          }
        }
      : {})
  })
}

async function deleteNonThreadWorktreeFallback({
  chat,
  deleteTarget,
  confirm,
  t,
  deps
}: {
  chat: StandaloneSidebarChat
  deleteTarget: ThreadDeleteTarget
  confirm: ConfirmationDialogContextValue
  t: Translate
  deps: StandaloneChatDeleteDeps
}): Promise<void> {
  const purgeTarget: WorktreePurgeTarget = {
    id: folderWorkspaceKey(deleteTarget.folderWorkspaceId),
    hostId: deleteTarget.executionHostId
  }
  const blocked = (): Promise<boolean> => deps.isBlockedByUnsavedFiles(purgeTarget, chat.title)
  if (await blocked()) {
    return
  }
  await deps.waitForChatDrafts(DRAFT_LOAD_TIMEOUT_MS)
  const canSkipWithoutDrafts = (): boolean => {
    if (!deps.areChatDraftsLoaded()) {
      return false
    }
    const lost = deps.collectLostTexts(purgeTarget)
    return lost.chatDrafts === 0 && lost.keptFiles.length === 0
  }
  const skipRequested = deps.skipDeleteConfirmEnabled()
  let skipConfirm = skipRequested && canSkipWithoutDrafts()
  if (!skipConfirm) {
    if (!deps.isTargetStillCurrent(deleteTarget)) {
      deps.notifyError(t('sidebar.standaloneChats.deleteError', 'Could not delete this chat.'))
      return
    }
    const confirmed = await promptFallbackFolderDelete({
      chat,
      confirm,
      t,
      deps,
      purgeTarget,
      allowDontAskAgain: !skipRequested
    })
    if (!confirmed) {
      return
    }
  }
  let needsConfirm = false
  const runDelete = (preserveDrafts: boolean): Promise<boolean | null> =>
    deps.deleteGuardedFolder(deleteTarget.folderWorkspaceId, deleteTarget.executionHostId, {
      blocked,
      stillValid: () => {
        if (
          !deps.isTargetStillCurrent(deleteTarget) ||
          deps.isBlockedByUnsavedFilesSync(purgeTarget, chat.title)
        ) {
          return false
        }
        if (preserveDrafts && !canSkipWithoutDrafts()) {
          needsConfirm = true
          return false
        }
        return true
      },
      ...(preserveDrafts ? { preserveUnsentChatDrafts: true } : {})
    })
  let deleted = await runDelete(skipConfirm)
  if (needsConfirm) {
    skipConfirm = false
    needsConfirm = false
    if (!deps.isTargetStillCurrent(deleteTarget)) {
      deps.notifyError(t('sidebar.standaloneChats.deleteError', 'Could not delete this chat.'))
      return
    }
    const confirmed = await promptFallbackFolderDelete({
      chat,
      confirm,
      t,
      deps,
      purgeTarget,
      allowDontAskAgain: false
    })
    if (!confirmed) {
      return
    }
    deleted = await runDelete(false)
  }
  if (deleted === false) {
    deps.notifyError(t('sidebar.standaloneChats.deleteError', 'Could not delete this chat.'))
  }
}

export async function deleteStandaloneChatFolder({
  chat,
  confirm,
  t,
  deps = DEFAULT_DELETE_DEPS
}: {
  chat: StandaloneSidebarChat
  confirm: ConfirmationDialogContextValue
  t: Translate
  deps?: StandaloneChatDeleteDeps
}): Promise<void> {
  const folder = deps.selectFolder(chat.folderWorkspaceId, chat.hostId)
  if (!folder) {
    deps.notifyError(t('sidebar.standaloneChats.deleteError', 'Could not delete this chat.'))
    return
  }
  const worktree = getFolderWorkspaceWorktree(folder)
  const targets = deps.buildThreadDeleteTargets([worktree])
  if (targets.length === 0) {
    deps.notifyError(t('sidebar.standaloneChats.deleteError', 'Could not delete this chat.'))
    return
  }
  if (isThreadWorktree(worktree)) {
    await deps.requestThreadDelete(targets)
    return
  }
  await deleteNonThreadWorktreeFallback({
    chat,
    deleteTarget: targets[0],
    confirm,
    t,
    deps
  })
}
