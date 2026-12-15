import { pickWslHostFolder } from '@/components/sidebar/project-admission/host-selection/add-repo-wsl-host-folder-picker'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { showWslHostWindowsDriveRefusal } from '@/lib/workspace/creation/wsl-host-windows-drive-refusal-toast'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  type ExecutionHostId,
  getRepoExecutionHostId,
  getRepoRoutingConnectionId,
  parseRoutableExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { getRepoKind } from '../../../../../../shared/repository/repo-kind'
import type { NestedRepoScanResult } from '../../../../../../shared/project/groups/project-group-types'
import type { ProjectMember } from '../../../../../../shared/project/project-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'

type MemberDisk = {
  pickFolder: () => Promise<string | null>
  probeMemberPath: typeof window.api.projects.probeMemberPath
  scanNested: () => Promise<NestedRepoScanResult>
}

export function projectMemberDisk(
  repo: Repo,
  environments: Parameters<typeof getWindowsPathAccess>[1]
): MemberDisk | null {
  const host = parseRoutableExecutionHostId(getRepoExecutionHostId(repo))
  if (getRepoRoutingConnectionId(repo)) {
    return null
  }
  if (host?.kind === 'local') {
    return {
      pickFolder: () => window.api.repos.pickFolder(),
      probeMemberPath: (args) => window.api.projects.probeMemberPath(args),
      scanNested: () => window.api.projectGroups.scanNested({ path: repo.path })
    }
  }
  if (host?.kind !== 'runtime') {
    return null
  }
  const access = getWindowsPathAccess(host.id, environments)
  if (!access) {
    return null
  }

  const target = { kind: 'environment', environmentId: host.environmentId } as const
  return {
    pickFolder: () =>
      pickWslHostFolder(access, {
        readHome: async () => repo.path,
        pickDirectory: (args) => window.api.shell.pickDirectory(args),
        onWindowsDriveRefusal: showWslHostWindowsDriveRefusal
      }),
    probeMemberPath: (args) =>
      callRuntimeRpc(target, 'project.probeMemberPath', args, { timeoutMs: 15_000, wake: true }),
    scanNested: () =>
      callRuntimeRpc(
        target,
        'projectGroup.scanNested',
        { path: repo.path },
        { timeoutMs: 20_000, wake: true }
      )
  }
}

export async function resolveDiskMember(
  disk: MemberDisk,
  path: string,
  hostRepos: readonly Repo[],
  hostId: ExecutionHostId
): Promise<ProjectMember> {
  const probed = await disk.probeMemberPath({ path })
  const matchingRepo = hostRepos.find(
    (candidate) => candidate.path === probed.path && getRepoKind(candidate) === probed.kind
  )
  const remote = probed.gitRemoteIdentity
  return {
    id: `member_${createNonSecureContextUuid()}`,
    displayName: matchingRepo?.displayName ?? probed.displayName,
    kind: probed.kind,
    ...(matchingRepo
      ? { repoId: matchingRepo.id }
      : { sourcePath: probed.path, sourceHostId: hostId }),
    ...(remote ? { gitRemoteIdentity: remote } : {})
  }
}
