import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { selectRuntimeAwareSshTargetLabel } from '@/store/slices/ssh/runtime-environment-ssh-selectors'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { wslHostEnvironmentLabel } from '../../../../shared/remote-runtime/wsl-hosts/wsl-host-types'
import type { AppState } from '@/store/types'
import { withClientSetupSettings } from '@/store/slices/worktrees/create/client-hook-settings'
import {
  projectGroupHookOwner,
  projectGroupHookTrustKey,
  type WorkspaceHookOwner
} from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

export function findHookRepo(
  state: Pick<AppState, 'repos' | 'projectGroups'>,
  repoId: string,
  hostId?: ExecutionHostId
) {
  const group = state.projectGroups.find(
    (entry) =>
      projectGroupHookTrustKey(entry) === repoId &&
      (!hostId || getRepoExecutionHostId(entry) === hostId)
  )
  if (group) {
    return projectGroupHookOwner(group) ?? undefined
  }
  return hostId
    ? state.repos.find((repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId)
    : state.repos.find((repo) => repo.id === repoId)
}

export function hookExecutionHostLabel(
  state: AppState,
  repo: WorkspaceHookOwner | undefined,
  inspectedHostId?: ExecutionHostId
): string | null {
  const host = parseExecutionHostId(inspectedHostId ?? (repo && getRepoExecutionHostId(repo)))
  if (!host) {
    return null
  }
  if (host.kind === 'local') {
    const wsl = repo && getRendererAppPlatform() === 'win32' ? parseWslUncPath(repo.path) : null
    return wsl ? wslHostEnvironmentLabel(wsl.distro) : null
  }
  // An SSH target behind a server has its own name in that server's catalog.
  if (host.kind === 'runtime' && repo) {
    const target = getRepoSshConnectionId(repo)
    if (target) {
      return selectRuntimeAwareSshTargetLabel(state, host.environmentId, target).trim() || target
    }
  }
  return selectExecutionHostDisplayLabel(state, host.id).trim() || host.id
}

/** The repo as the runtime host will run setup for it, so approval and execution share one policy. */
export function findHookPolicyRepo(
  state: Pick<AppState, 'repos' | 'projectGroups'>,
  repoId: string,
  scriptKind: string,
  hostId?: ExecutionHostId,
  includeClientSetupSettings = false
) {
  const found = findHookRepo(state, repoId, hostId)
  const row = scriptKind === 'setup' ? state.repos.find((repo) => repo === found) : undefined
  return row && includeClientSetupSettings ? withClientSetupSettings(row, state.repos) : found
}

/** Inspect on the captured runtime owner, then explicit host, then repo owner; never substitute focused host, including server-owned SSH repos. */
export function hookRepoOwnerHostId(
  state: AppState,
  repoId: string,
  hostId?: ExecutionHostId,
  runtimeOwnerEnvironmentId?: string | null
): ExecutionHostId {
  const ownerEnvironmentId = runtimeOwnerEnvironmentId?.trim()
  if (ownerEnvironmentId) {
    return toRuntimeExecutionHostId(ownerEnvironmentId)
  }
  const rows = hostId ? [] : state.repos.filter((entry) => entry.id === repoId)
  // Why: with the id on two hosts, trusting one row's script could run the other's unseen.
  if (rows.length > 1) {
    throw new Error('The project exists on more than one host.')
  }
  const repo = rows[0] ?? null
  const ownerHostId = hostId ?? (repo ? getRepoExecutionHostId(repo) : null)
  if (!ownerHostId) {
    throw new Error('The project host is unknown.')
  }
  return ownerHostId
}
