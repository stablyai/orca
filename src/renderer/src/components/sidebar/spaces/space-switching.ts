import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { getProjectGroupSubtreeIds } from '#shared/project/groups/project-groups'
import { getProjectGroupHeaderKey } from '#shared/sidebar-list/sections/group-keys'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { getPublishedVisibleWorktreeShortcutTargets } from '../worktree-list/listing/visible-worktrees'
import { spaceIdOfProject } from '@/lib/spaces/space-layout'
import { isScoped } from '@/lib/spaces/space-scope'
import { readSpaces, setActiveSpaceId, useSpaces } from '@/lib/spaces/space-storage'

export function showSpace(spaceId: string): void {
  if (spaceId === readSpaces().active.id) {
    return
  }
  if (useAppStore.getState().filterRepoIds.length > 0) {
    // It names projects of the Space being left.
    appStoreActions.setFilterRepoIds([])
  }
  setActiveSpaceId(spaceId)
}

export function showSpaceOfProject(projectId: string): void {
  const spaces = readSpaces()
  if (isScoped(spaces)) {
    showSpace(spaceIdOfProject(spaces.layout, projectId))
  }
}

/** A group is listed in every Space that holds one of its projects, or in all if it has a folder. */
export function showSpaceOfGroup(rowKey: string): void {
  const { layout, active } = readSpaces()
  const { folderWorkspaces, projectGroups, repos } = useAppStore.getState()
  const group = projectGroups.find(({ id }) => getProjectGroupHeaderKey(id) === rowKey)
  if (!group) {
    return
  }
  const groupIds = getProjectGroupSubtreeIds(projectGroups, group.id)
  if (folderWorkspaces.some(({ projectGroupId }) => groupIds.has(projectGroupId))) {
    return
  }
  const members = repos.filter(
    ({ projectGroupId, hiddenAt }) =>
      projectGroupId && groupIds.has(projectGroupId) && hiddenAt === undefined
  )
  if (members.length > 0 && !members.some(({ id }) => spaceIdOfProject(layout, id) === active.id)) {
    showSpaceOfProject(members[0].id)
  }
}

/** For a reveal request, which would blame the filters if the Space were not on screen yet. */
export function showSpaceToReveal(): void {
  if (isScoped(readSpaces())) {
    flushSync(showSpaceOfOpenWorkspace)
  }
}

function showSpaceOfOpenWorkspace(): void {
  const state = useAppStore.getState()
  const { activeWorktreeId: id, activeWorkspaceExecutionHostId: hostId } = state
  const workspace = id ? state.getKnownWorktreeById(id, hostId ?? undefined) : null
  // A row on the list can belong to a parent in this Space, so opening it needs no other one.
  const listed = getPublishedVisibleWorktreeShortcutTargets()?.some(
    (row) => row.id === id && (!row.executionHostId || row.executionHostId === hostId)
  )
  if (
    workspace &&
    !listed &&
    state.repos.some((repo) => repo.id === workspace.repoId) &&
    // Bots list these, and Bots show in every Space.
    !readBotHiddenWorktreeIdentities(state, readRuntimeStatuses()).has(
      getWorktreeHostIdentity(workspace)
    )
  ) {
    showSpaceOfProject(workspace.repoId)
  }
}

function followOpenWorkspace(): () => void {
  let previous = useAppStore.getState()
  return subscribeAppStoreKeys(
    ['activeWorktreeId', 'activeWorkspaceExecutionHostId', 'pendingRevealWorktree'],
    () => {
      const state = useAppStore.getState()
      const before = previous
      previous = state
      const reveal = state.pendingRevealWorktree
      const opened =
        state.activeWorktreeId !== before.activeWorktreeId ||
        state.activeWorkspaceExecutionHostId !== before.activeWorkspaceExecutionHostId
      const revealed =
        reveal !== before.pendingRevealWorktree &&
        reveal?.worktreeId === state.activeWorktreeId &&
        !reveal?.keepFolds
      if ((opened || revealed) && !isAutomaticWorkspaceOpen()) {
        showSpaceOfOpenWorkspace()
      }
    }
  )
}

/** Outside the sidebar, which pages such as Settings take away while projects still open there. */
export function SpaceFollower(): null {
  const scoped = isScoped(useSpaces())
  useEffect(() => (scoped ? followOpenWorkspace() : undefined), [scoped])
  return null
}
