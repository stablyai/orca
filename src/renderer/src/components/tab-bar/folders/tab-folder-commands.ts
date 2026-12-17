import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { areTabFoldersEnabled } from './tab-folders-setting'
import {
  isOwnWorkspaceKey,
  ownWorkspaceEntries
} from '@/lib/workspace/ownership/own-workspace-entries'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { openingInTabFolder } from '@/runtime/workspace-layout/commands/open-tab-folder-intent'
import { shownTabFolderId } from './tab-folder-shown-row'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type {
  TabFolder,
  TabFolderCommand,
  TabGroup
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'

/** Main changes folders and its frame draws them; a host that cannot is told, nothing is drawn. */
export function sendTabFolderCommand(worktreeId: string, command: TabFolderCommand): void {
  const unavailable = (): void => {
    toast.error(
      translate(
        'components.tab.bar.TabFolder.unavailable',
        "Tab groups aren't available for this workspace's host. Update Orca on that host."
      )
    )
  }
  // A paired server older than tab groups would refuse the command as malformed.
  const environmentId = runtimeEnvironmentIdUnlessTwin(useAppStore.getState(), worktreeId)
  const status = environmentId
    ? lastVerifiedRuntimeStatus(readRuntimeHostStatusEntry(environmentId))
    : undefined
  if (status && !status.capabilities?.includes(SESSION_TABS_FOLDERS_RUNTIME_CAPABILITY)) {
    unavailable()
    return
  }
  const sent = sendLayoutCommandToOwner(worktreeId, command, {
    apply: () => {},
    asToday: unavailable,
    refused: () => {
      toast.error(translate('components.tab.bar.TabFolder.failed', "Couldn't update the tab group"))
    }
  })
  if (!sent) {
    unavailable()
  }
}

/** A user's new-tab action in a group's strip: its tab opens in the folder whose row shows. */
export function openInShownTabFolder<T>(
  worktreeId: string,
  groupId: string | undefined,
  open: () => T
): T {
  // A teammate's viewed workspace is theirs to group.
  const folderId =
    groupId && isOwnWorkspaceKey(worktreeId)
      ? shownTabFolderId(useAppStore.getState(), worktreeId, groupId)
      : null
  return openingInTabFolder(folderId && groupId ? { worktreeId, groupId, folderId } : null, open)
}

let pendingRenameFolderId: string | null = null
let renameRequestedFromMenu = false

/** A new folder's head opens its name for editing once main's frame draws it. */
export function requestTabFolderRename(folderId: string): void {
  pendingRenameFolderId = folderId
  renameRequestedFromMenu = true
}

/** A tab menu's close: focus stays for the new folder's name field instead of returning to the tab,
 *  which would end the rename, whether main's frame drew the head before or after the menu closed. */
export function keepFocusForTabFolderRename(event: Event): void {
  if (renameRequestedFromMenu) {
    renameRequestedFromMenu = false
    event.preventDefault()
  }
}

export function isTabFolderRenameRequested(folderId: string): boolean {
  return pendingRenameFolderId === folderId
}

export function clearTabFolderRenameRequest(folderId: string): void {
  if (pendingRenameFolderId === folderId) {
    pendingRenameFolderId = null
  }
}

export type TabFolderMenuTarget = {
  worktreeId: string
  group: TabGroup
  folder: TabFolder | undefined
}

/** The tab's workspace, group and folder, read when its menu opens. */
export function readTabFolderMenuTarget(
  unifiedTabId: string,
  groupId: string
): TabFolderMenuTarget | null {
  const state = useAppStore.getState()
  if (!areTabFoldersEnabled(state)) {
    return null
  }
  const { unifiedTabsByWorktree, groupsByWorktree } = state
  // A teammate's viewed workspace is theirs to group, not this window's.
  for (const [worktreeId, tabs] of ownWorkspaceEntries(unifiedTabsByWorktree)) {
    if (!tabs.some((tab) => tab.id === unifiedTabId && tab.groupId === groupId)) {
      continue
    }
    const group = groupsByWorktree[worktreeId]?.find((entry) => entry.id === groupId)
    if (!group) {
      return null
    }
    const folder = group.folders?.find((entry) => entry.tabIds.includes(unifiedTabId))
    return { worktreeId, group, folder }
  }
  return null
}

export function nextTabFolderName(group: TabGroup): string {
  const names = new Set(group.folders?.map((folder) => folder.name))
  for (let number = 1; ; number++) {
    const name = translate('components.tab.bar.TabFolder.defaultName', 'Group {{number}}', {
      number
    })
    if (!names.has(name)) {
      return name
    }
  }
}
