import { useMemo } from 'react'
import { shallow } from '@/store/shallow'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import {
  findWslMovedProjectForWorkspace,
  movedProjectForKey
} from '@/store/repos/wsl-moved-projects'
import { wslMovedProjectHasHostRow } from '@/store/repos/wsl-moved-project-host-row'
import { isHostCatalogIdentityCurrent } from '@/store/host-catalog/host-catalog-fence'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { WslMovedProject } from '#shared/wsl-move/wsl-moved-project'
import { findWslMovedHostWorkspace } from '@/store/repos/wsl-moved-project-host-workspace'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { firstRegisteredStructuredChatTab } from '@/lib/agent-session/tab-identity/structured-chat-tab-index'
import { splitWorktreeIdForFilesystem } from '../../../../../../shared/worktree/id'
import { nativeChatPathBase } from '../../../../../../shared/native-chat/file-access/native-chat-path-base'
import { createNativeChatTabOwnerSelector } from '@/lib/agent-session/tab-identity/native-chat-tab-owner'
import { resolveNativeChatSessionFolder } from '../../pane/routing/native-chat-tab-directory'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'
import { wslMovedChatPathText, type WslMovedChatFolder } from './wsl-moved-chat-folder'

const MOVED_CHAT_KEYS = [
  'wslMovedProjects',
  'repos',
  'worktreesByRepo',
  'folderWorkspaces',
  'projectGroups',
  'runtimeEnvironments',
  'removedRuntimeEnvironmentIds',
  'repoCatalogByHost',
  'folderWorkspaceCatalogByHost',
  'structuredSessionLaunchDirectoryByTabId'
] as const

export type WslMovedChatState = Pick<
  AppState,
  (typeof MOVED_CHAT_KEYS)[number] | 'tabsByWorktree' | 'unifiedTabsByWorktree'
>

/** The host's own lists are in without the project; its workspaces can still be loading while its row is there. */
function isDeletedOnHost(
  state: WslMovedChatState,
  project: WslMovedProject,
  environmentId: string
): boolean {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const lists = [state.repoCatalogByHost[hostId]]
  if (project.kind === 'folder') {
    lists.push(state.folderWorkspaceCatalogByHost[hostId])
  }
  return (
    lists.every((list) => list !== undefined && isHostCatalogIdentityCurrent(state, list)) &&
    !wslMovedProjectHasHostRow(state, project)
  )
}

/** How a chat kept on this computer opens files of its project, now on a WSL host; null for any other. */
export function resolveWslMovedChatFileLinkContext(
  state: WslMovedChatState,
  tabId: string,
  owner: string | null
): NativeChatFileLinkContext | null {
  const project = owner === null ? null : movedProjectForKey(state.wslMovedProjects, owner)
  if (owner === null || !project) {
    return null
  }
  const chat = firstRegisteredStructuredChatTab(state.unifiedTabsByWorktree[owner], tabId)
  // The host may list a folder under the same id, so a kept chat is also known by its own id.
  const keptHere = chat !== undefined && project.localChatIds?.includes(chat.entityId) === true
  if (!keptHere && !findWslMovedProjectForWorkspace(state, owner)) {
    return null
  }
  const oldRoot =
    project.kind === 'folder'
      ? project.path
      : (splitWorktreeIdForFilesystem(owner)?.worktreePath ?? project.path)
  const host = findWslMovedHostWorkspace(state, project, oldRoot)
  const workspace = host?.workspace ?? null
  const folder: WslMovedChatFolder = {
    projectName: project.displayName,
    distro: project.distro,
    oldRoot,
    isProjectListed: workspace !== null,
    isProjectDeleted:
      host !== null && !workspace && isDeletedOnHost(state, project, host.environmentId),
    hostRoot: host?.folderPath ?? null
  }
  const oldBase =
    nativeChatPathBase(oldRoot, resolveNativeChatSessionFolder(state, tabId, owner)) ?? oldRoot
  return {
    worktreeId: workspace?.key ?? owner,
    worktreePath: workspace?.path ?? oldRoot,
    runtimeEnvironmentId: host?.environmentId ?? null,
    pathBase: wslMovedChatPathText(oldBase, folder),
    wslMove: folder
  }
}

export function createWslMovedChatFileLinkContextSelector(tabId: string) {
  const selectOwner = createNativeChatTabOwnerSelector(tabId)
  let inputs: unknown[] | null = null
  let context: NativeChatFileLinkContext | null = null
  return (state: WslMovedChatState): NativeChatFileLinkContext | null => {
    if (state.wslMovedProjects.length === 0) {
      return null
    }
    const owner = selectOwner(state)
    const next = [
      owner,
      owner === null ? undefined : state.unifiedTabsByWorktree[owner],
      state.structuredSessionLaunchDirectoryByTabId[tabId],
      state.wslMovedProjects,
      state.repos,
      selectWorktreesByRepo(state),
      selectFolderWorkspaces(state),
      state.projectGroups,
      state.runtimeEnvironments,
      state.removedRuntimeEnvironmentIds,
      state.repoCatalogByHost,
      state.folderWorkspaceCatalogByHost
    ]
    if (!inputs || !shallow(inputs, next)) {
      inputs = next
      const resolved = resolveWslMovedChatFileLinkContext(state, tabId, owner)
      // Catalog churn must not re-render the transcript with an equal context.
      context = sameContext(context, resolved) ? context : resolved
    }
    return context
  }
}

function sameContext(
  left: NativeChatFileLinkContext | null,
  right: NativeChatFileLinkContext | null
): boolean {
  if (!left || !right) {
    return left === right
  }
  return (
    shallow(left.wslMove, right.wslMove) &&
    shallow({ ...left, wslMove: null }, { ...right, wslMove: null })
  )
}

export function useWslMovedChatFileLinkContext(tabId: string): NativeChatFileLinkContext | null {
  const selectContext = useMemo(() => createWslMovedChatFileLinkContextSelector(tabId), [tabId])
  return useAppStoreFields(
    ['tabsByWorktree', 'unifiedTabsByWorktree', ...MOVED_CHAT_KEYS],
    selectContext
  )
}
