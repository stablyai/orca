import { useEffect } from 'react'
import { flushSync } from 'react-dom'
import { isAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { AppState } from '@/store/types'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { getPublishedVisibleWorktreeShortcutTargets } from '../worktree-list/listing/visible-worktrees'
import { DEFAULT_SPACE_ID, moveProjects, spaceIdOfProject } from './space-layout'
import { isScoped } from './space-scope'
import { readSpaces, saveSpaces, setActiveSpaceId, useSpaces } from './space-storage'

/** A row this young was just added here; older ones arrive when a host reconnects. */
const JUST_ADDED_MS = 60_000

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
    !workspace.botOwner &&
    state.repos.some((repo) => repo.id === workspace.repoId)
  ) {
    showSpaceOfProject(workspace.repoId)
  }
}

/** What was just added joins the Space on screen, or it would vanish at once. */
function claimAddedProjects(state: AppState, before: AppState): void {
  const { layout, active } = readSpaces()
  // A reload lists every project anew, so only what came after it counts.
  const since = Math.max(Date.now() - JUST_ADDED_MS, performance.timeOrigin)
  const known = new Set(before.repos.map((repo) => repo.id))
  const added = state.repos
    .filter((repo) => repo.addedAt >= since && !known.has(repo.id))
    .map((repo) => repo.id)
    .filter((id) => spaceIdOfProject(layout, id) === DEFAULT_SPACE_ID)
  if (added.length > 0 && active.id !== DEFAULT_SPACE_ID) {
    saveSpaces((current) => moveProjects(current, added, active.id))
  }
}

function followOpenWorkspace(): () => void {
  let previous = useAppStore.getState()
  return subscribeAppStoreKeys(
    ['activeWorktreeId', 'activeWorkspaceExecutionHostId', 'pendingRevealWorktree', 'repos'],
    () => {
      const state = useAppStore.getState()
      const before = previous
      previous = state
      if (state.repos !== before.repos) {
        claimAddedProjects(state, before)
      }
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
