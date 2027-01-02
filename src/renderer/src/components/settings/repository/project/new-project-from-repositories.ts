import { toast } from 'sonner'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import type { ProjectMember } from '#shared/project/project-types'
import { getProjectHostSetupForRepo } from '#shared/project/host-setup/project-host-setup-lookup'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { Repo } from '#shared/repository/repo-types'
import {
  isEphemeralVmRuntimeEnvironment,
  isWslHostRuntimeEnvironment
} from '#shared/remote-runtime/host-catalog/runtime-environments'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useRuntimeHostConfirmedConnected } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreFields } from '@/store/use-app-store-keys'

export function linkedMemberForRepo(repo: Repo, sourcePath?: string): ProjectMember {
  return {
    id: `member_${repo.id}`,
    displayName: repo.displayName,
    kind: isFolderRepo(repo) ? 'folder' : 'git',
    repoId: repo.id,
    ...(sourcePath !== undefined ? { sourcePath } : {}),
    ...(repo.gitRemoteIdentity ? { gitRemoteIdentity: repo.gitRemoteIdentity } : {})
  }
}

export function useLinkableRepositories(
  repo: Repo,
  members: readonly ProjectMember[],
  hostRepos: readonly Repo[],
  hostRepoByPath: ReadonlyMap<string, Repo>
): ProjectMember[] {
  const sourceHostId = getRepoExecutionHostId(repo)
  const environmentId = useAppStoreFields(
    ['runtimeEnvironments', 'wslHostServerFiles'],
    (state) =>
      state.runtimeEnvironments.find(
        (entry) =>
          toRuntimeExecutionHostId(entry.id) === sourceHostId &&
          !isEphemeralVmRuntimeEnvironment(entry) &&
          (state.wslHostServerFiles !== 'missing' || !isWslHostRuntimeEnvironment(entry))
      )?.id
  )
  const connected = useRuntimeHostConfirmedConnected(environmentId ?? null)
  if (sourceHostId === LOCAL_EXECUTION_HOST_ID ? isWebClientLocation() : !connected) {
    return []
  }
  const sourceMembers =
    !isFolderRepo(repo) && !members.some((member) => member.repoId === repo.id)
      ? [linkedMemberForRepo(repo), ...members]
      : members
  return sourceMembers
    .filter((member) => member.kind === 'git')
    .flatMap((member): ProjectMember[] => {
      const sourcePath = member.sourceHostId === sourceHostId ? member.sourcePath : undefined
      const registered = member.repoId
        ? hostRepos.find((candidate) => candidate.id === member.repoId)
        : sourcePath && hostRepoByPath.get(normalizeRuntimePathForComparison(sourcePath))
      const { defaultBaseBranch, defaultRemote } = member
      const defaults = { defaultBaseBranch, defaultRemote }
      if (registered) {
        return isFolderRepo(registered) ? [] : [{ ...linkedMemberForRepo(registered), ...defaults }]
      }
      const { id, displayName, gitRemoteIdentity } = member
      return !member.repoId && sourcePath
        ? [
            {
              id,
              displayName,
              kind: 'git',
              sourcePath,
              sourceHostId,
              gitRemoteIdentity,
              ...defaults
            }
          ]
        : []
    })
}

export async function finishNewProjectFromRepositories(
  repoId: string,
  hostId: ExecutionHostId,
  existingRepoIds: ReadonlySet<string>,
  members: readonly ProjectMember[],
  isCurrent: () => boolean
): Promise<void> {
  const host = parseExecutionHostId(hostId)
  const runtimeEnvironmentId = host?.kind === 'runtime' ? host.environmentId : null
  await appStoreActions.fetchRepos({ runtimeEnvironmentId })
  const { repos, projects, projectHostSetups } = useAppStore.getState()
  const hostRepos = repos.filter((repo) => getRepoExecutionHostId(repo) === hostId)
  const folder = hostRepos.find((repo) => repo.id === repoId && isFolderRepo(repo))
  const setup = folder && getProjectHostSetupForRepo(projectHostSetups, folder)
  // Another window can add and fill this project while the dialog is open; keep its members.
  const hasMembers = projects.some(
    (project) => project.id === setup?.projectId && project.members?.length
  )
  if (!existingRepoIds.has(repoId) && !hasMembers) {
    const gitIds = new Set(hostRepos.filter((repo) => !isFolderRepo(repo)).map((repo) => repo.id))
    const available = members.every((member) => !member.repoId || gitIds.has(member.repoId))
    const unique = new Map(members.map((member) => [member.repoId ?? member.sourcePath, member]))
    const linked = Array.from(unique.values(), (member) =>
      member.repoId ? member : { ...member, id: `member_${createNonSecureContextUuid()}` }
    )
    const nextMembers = folder ? [linkedMemberForRepo(folder), ...linked] : null
    const saved =
      nextMembers &&
      setup &&
      available &&
      (await appStoreActions.updateProject(setup.projectId, { members: nextMembers }, hostId))
    if (!saved) {
      toast.error(
        translate(
          'settings.project.members.newProjectLinkFailed',
          'Project created, but its repositories weren’t linked. Add them in its settings.'
        )
      )
    }
  }
  if (!isCurrent()) {
    return
  }
  appStoreActions.setSettingsSearchQuery('')
  appStoreActions.openSettingsTarget({ pane: 'repo', repoId, hostId })
}
