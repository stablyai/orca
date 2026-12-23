import type { FolderProjectGroupTarget } from '@/lib/workspace/creation/folder-project-group-target'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSource } from '../../../../../shared/workspace/creation/workspace-source'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { getHeaderCreateWorkspaceTarget } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import {
  currentWindowProjectClaim,
  currentWindowWorkspaceClaims,
  isWorkspaceWindow,
  type useCurrentWindowProjectClaim
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

export type ProjectWindowClaimRef = NonNullable<ReturnType<typeof useCurrentWindowProjectClaim>>

export type ScopedWindowComposerModalData = {
  initialRepoId?: string
  initialProjectGroup?: FolderProjectGroupTarget
  initialWorkspaceTarget?: ReturnType<
    typeof getHeaderCreateWorkspaceTarget
  >['initialWorkspaceTarget']
  lockProject?: boolean
  telemetrySource: WorkspaceSource
}

/** Find the repository registration owned by a project window claim, matching the exact host only (W12). */
export function findProjectWindowRepo(
  repos: readonly Repo[],
  claim: { readonly hostId: ExecutionHostId; readonly repoId: string } | null
): Repo | undefined {
  if (!claim) {
    return undefined
  }
  return repos.find(
    (repo) => repo.id === claim.repoId && getRepoExecutionHostId(repo) === claim.hostId
  )
}

/** Build new-workspace-composer modal data pre-seeded and fixed to the current project window's claimed repo and host. */
export function buildProjectWindowComposerModalData(
  state: {
    readonly repos: readonly Repo[]
    readonly projectHostSetups: readonly ProjectHostSetup[]
  },
  telemetrySource: WorkspaceSource
): ScopedWindowComposerModalData | null {
  const claim = currentWindowProjectClaim()
  if (!claim) {
    return null
  }
  const repo = findProjectWindowRepo(state.repos, claim)
  if (!repo) {
    return { initialRepoId: claim.repoId, lockProject: true, telemetrySource }
  }
  return {
    initialRepoId: repo.id,
    ...getHeaderCreateWorkspaceTarget(repo, state.repos, state.projectHostSetups),
    lockProject: true,
    telemetrySource
  }
}

export function openProjectWindowCreateComposer(
  telemetrySource: WorkspaceSource = 'sidebar'
): boolean {
  const state = useAppStore.getState()
  const data = buildProjectWindowComposerModalData(state, telemetrySource)
  if (!data) {
    return false
  }
  state.openModal('new-workspace-composer', data)
  return true
}

/** Build new-workspace-composer modal data for a workspace window: project defaults to the active workspace's project and remains changeable. */
export function buildWorkspaceWindowComposerModalData(
  state: {
    readonly repos: readonly Repo[]
    readonly projectHostSetups: readonly ProjectHostSetup[]
    readonly folderWorkspaces?: readonly FolderWorkspace[]
    readonly projectGroups?: readonly ProjectGroup[]
    readonly activeWorkspaceKey?: string | null
    readonly activeWorktreeId?: string | null
    readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
    readonly activeRepoId?: string | null
  },
  telemetrySource: WorkspaceSource
): ScopedWindowComposerModalData | null {
  if (!isWorkspaceWindow()) {
    return null
  }
  const claims = currentWindowWorkspaceClaims()
  const activeKey =
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey ?? null, state.activeWorktreeId ?? null) ??
    claims[0]?.workspaceKey ??
    null
  const activeHostId =
    normalizeExecutionHostId(state.activeWorkspaceExecutionHostId ?? null) ??
    claims.find((claim) => claim.workspaceKey === activeKey)?.hostId ??
    claims[0]?.hostId ??
    null

  if (activeKey) {
    const parsed = parseWorkspaceKey(activeKey)
    if (parsed?.type === 'folder') {
      const groups = state.projectGroups ?? []
      const matches = selectFolderWorkspaces(state)?.filter(
        (candidate) =>
          candidate.id === parsed.folderWorkspaceId &&
          (!activeHostId || getFolderWorkspaceHostId(candidate, groups) === activeHostId)
      )
      const folder = matches?.length === 1 ? matches[0] : null
      if (folder?.projectGroupId) {
        return {
          initialProjectGroup: {
            projectGroupId: folder.projectGroupId,
            hostId: getFolderWorkspaceHostId(folder, groups)
          },
          telemetrySource
        }
      }
    }
    const repoId = getRepoIdFromWorktreeId(activeKey) ?? state.activeRepoId ?? null
    if (repoId) {
      const repo =
        (activeHostId
          ? findProjectWindowRepo(state.repos, { hostId: activeHostId, repoId })
          : undefined) ?? state.repos.find((candidate) => candidate.id === repoId)
      if (repo) {
        return {
          initialRepoId: repo.id,
          ...getHeaderCreateWorkspaceTarget(repo, state.repos, state.projectHostSetups),
          telemetrySource
        }
      }
      return { initialRepoId: repoId, telemetrySource }
    }
  }
  return { telemetrySource }
}

export function openWorkspaceWindowCreateComposer(
  telemetrySource: WorkspaceSource = 'sidebar'
): boolean {
  const state = useAppStore.getState()
  const data = buildWorkspaceWindowComposerModalData(state, telemetrySource)
  if (!data) {
    return false
  }
  state.openModal('new-workspace-composer', data)
  return true
}
