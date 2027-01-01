import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoHostIdentity,
  getRepoRegistrationHostIds
} from '#shared/repository/repo-host-identity'
import { getNewWorkspaceDialogEligibleRepos } from '#shared/new-workspace/new-workspace-dialog-repo'
import { useAppStore } from '@/store'
import {
  getRepoWorkspaceCreationTargetHint,
  type WorkspaceCreationTargetHint
} from '@/lib/workspace/creation/project-host-workspace-target'

/** A single-host project header's create target; host-localized headers pin over defaultWorktreeHostId, unified ones honor it. */
export function getHeaderCreateWorkspaceTarget(
  repo: Repo,
  repos: readonly Repo[],
  projectHostSetups: readonly ProjectHostSetup[],
  options: { hostLocalized?: boolean; hasDefaultWorktreeHost?: boolean } = {}
): { initialWorkspaceTarget?: WorkspaceCreationTargetHint } {
  // A unified project header must not pin whichever host owns existing worktrees over defaultWorktreeHostId.
  if (!options.hostLocalized && options.hasDefaultWorktreeHost) {
    return {}
  }
  // In unified Automatic mode, a unique id already names one checkout; only disambiguate shared repo ids.
  if (!options.hostLocalized && getRepoRegistrationHostIds(repos, repo.id).size < 2) {
    return {}
  }
  const identity = getRepoHostIdentity(repo)
  const eligible = getNewWorkspaceDialogEligibleRepos(repos)
  // Plumbing repos the composer can't target keep the id path, which maps them to an eligible sibling.
  if (!eligible.some((candidate) => getRepoHostIdentity(candidate) === identity)) {
    return {}
  }
  const targetHint = getRepoWorkspaceCreationTargetHint(repo, projectHostSetups)
  if (!targetHint.projectHostSetupId) {
    // Without a stored setup in a populated setup store, { projectId, hostId } fails closed.
    if (projectHostSetups.length > 0) {
      return {}
    }
    const repoHostId = getRepoExecutionHostId(repo)
    const repoProjectKey = getProjectIdentityKey(repo)
    const sameHostCheckouts = eligible.filter(
      (candidate) =>
        getRepoExecutionHostId(candidate) === repoHostId &&
        getProjectIdentityKey(candidate) === repoProjectKey
    )
    if (sameHostCheckouts.length > 1) {
      return {}
    }
  }
  return { initialWorkspaceTarget: targetHint }
}

/** A project header's Create: the composer seeded with its repo, pinned to its host when its rows all sit there. */
export function openHeaderCreateComposer(
  repo: Repo,
  {
    pinHost,
    hostLocalized,
    startsChat
  }: {
    pinHost: boolean
    hostLocalized?: boolean
    /** Opens where new chats start instead of always asking for a new workspace. */
    startsChat?: boolean
  }
): void {
  const { repos, projectHostSetups, settings, openModal } = useAppStore.getState()
  const hasDefaultWorktreeHost =
    normalizeDefaultWorktreeHostId(settings?.defaultWorktreeHostId) !== null
  openModal('new-workspace-composer', {
    initialRepoId: repo.id,
    ...(startsChat ? {} : { startsWorkspace: true }),
    ...(pinHost
      ? getHeaderCreateWorkspaceTarget(repo, repos, projectHostSetups, {
          hostLocalized,
          hasDefaultWorktreeHost
        })
      : {}),
    telemetrySource: 'sidebar'
  })
}
