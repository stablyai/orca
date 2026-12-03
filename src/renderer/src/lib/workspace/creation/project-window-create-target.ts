import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorkspaceSource } from '../../../../../shared/workspace/creation/workspace-source'
import { getHeaderCreateWorkspaceTarget } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import {
  currentWindowProjectClaim,
  type useCurrentWindowProjectClaim
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'

export type ProjectWindowClaimRef = NonNullable<ReturnType<typeof useCurrentWindowProjectClaim>>

/** Find the repository registration owned by a project window claim, preferring exact host match. */
export function findProjectWindowRepo(
  repos: readonly Repo[],
  claim: { readonly hostId: ExecutionHostId; readonly repoId: string } | null
): Repo | undefined {
  if (!claim) {
    return undefined
  }
  return (
    repos.find(
      (repo) => repo.id === claim.repoId && getRepoExecutionHostId(repo) === claim.hostId
    ) ?? repos.find((repo) => repo.id === claim.repoId)
  )
}

/** Build new-workspace-composer modal data pre-seeded to the current project window's claimed repo and host. */
export function buildProjectWindowComposerModalData(
  state: {
    readonly repos: readonly Repo[]
    readonly projectHostSetups: readonly ProjectHostSetup[]
  },
  telemetrySource: WorkspaceSource
): {
  initialRepoId?: string
  initialWorkspaceTarget?: ReturnType<
    typeof getHeaderCreateWorkspaceTarget
  >['initialWorkspaceTarget']
  telemetrySource: WorkspaceSource
} | null {
  const claim = currentWindowProjectClaim()
  if (!claim) {
    return null
  }
  const repo = findProjectWindowRepo(state.repos, claim)
  if (!repo) {
    return { initialRepoId: claim.repoId, telemetrySource }
  }
  return {
    initialRepoId: repo.id,
    ...getHeaderCreateWorkspaceTarget(repo, state.repos, state.projectHostSetups),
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
