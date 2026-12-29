import { homedir } from 'node:os'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { skillScanSourceKinds } from '../../../skills/discovery/skill-discovery-source-filter'
import type { SkillDiscoveryTarget } from '#shared/skills/discovery/skills'
import {
  refreshPolytokenProfile,
  polytokenHostProfile
} from '../../../agent-hooks/installation/agent-home-login-shell'
import { polytokenLaunchRoots } from '../../../agent-hooks/polytoken/polytoken-launch-roots'
import { getWslHomeAsync } from '../../../wsl/discovery/distro-catalog'
import { parseWslUncPath, toLinuxPath } from '../../../../shared/file-access/wsl-paths'
import {
  getConnectionExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { SkillInstallDestinationAuthority } from '../../../skills/install/skill-install-destinations'
import {
  resolveEnvironmentSkillProviderRoots,
  polytokenSkillRoot,
  resolveWslSkillProviderRoots,
  withClaudeSkillProviderRoot
} from '../../../skills/providers/skill-provider-runtime-roots'
import type { SkillInstallRequest } from '../../../../shared/skills/installation/skill-install-contract'
import type { SkillProviderRootOverrides } from '../../../skills/providers/skill-provider-destinations'
import type { RuntimeSkillCommandHost } from './runtime-skill-command-contract'

/** Whether the destination lives on an SSH target; a workspace that cannot be placed throws. */
export async function isSkillSshDestination(
  host: RuntimeSkillCommandHost,
  destination: SkillInstallRequest['destination']
): Promise<boolean> {
  if (destination.scope === 'global') {
    return destination.executionTarget?.kind === 'ssh'
  }
  if (destination.worktreeId) {
    const repos = host
      .listRepos()
      .filter((candidate) => candidate.id === getRepoIdFromWorktreeId(destination.worktreeId!))
    const hostIds = new Set(repos.map((repo) => getRepoExecutionHostId(repo)))
    if (hostIds.size > 1) {
      throw new Error('skill-install-workspace-host-ambiguous')
    }
    const executionHost = parseExecutionHostId([...hostIds][0])
    if (!executionHost || executionHost.kind === 'local') {
      return false
    }
    // Non-SSH hosts retain local-path fallthrough; runtime-owned repos must not fail SSH classification.
    if (executionHost.kind !== 'ssh') {
      return false
    }
    // Resolve host-qualified inventory: worktree ids collide and showManagedWorktree lacks the SSH row's hostId.
    const worktrees = (await host.listResolvedWorktrees()).filter(
      (candidate) =>
        candidate.id === destination.worktreeId &&
        (!candidate.hostId || candidate.hostId === executionHost.id)
    )
    if (worktrees.length !== 1) {
      throw new Error(
        worktrees.length > 1
          ? 'skill-install-workspace-host-ambiguous'
          : 'skill-install-workspace-not-found'
      )
    }
    return true
  }
  const folders = host
    .listFolderWorkspaces()
    .filter((candidate) => candidate.id === destination.folderWorkspaceId)
  const folderHosts = new Set(folders.map((folder) => folderExecutionHostId(folder)))
  if (folders.length > 1 || folderHosts.size > 1) {
    throw new Error('skill-install-workspace-host-ambiguous')
  }
  // Only SSH connectionId selected this branch historically; other hosts retain local fallback.
  return Boolean(folders[0]) && parseExecutionHostId([...folderHosts][0])?.kind === 'ssh'
}

const PASSIVE_PROFILE_WAIT_MS = 350

export async function resolveSkillProviderRoots(
  host: RuntimeSkillCommandHost,
  destination: {
    scope: 'global' | 'workspace'
    homeDirectory: string
    workspaceDirectory?: string
    wslDistro?: string
  } & Pick<SkillDiscoveryTarget, 'sourceKinds' | 'refresh'>,
  purpose: 'install' | 'discovery' = 'install'
): Promise<SkillProviderRootOverrides> {
  if (destination.scope !== 'global') {
    return {}
  }
  const discovery =
    purpose === 'discovery' &&
    skillScanSourceKinds(destination.sourceKinds)?.includes('home') !== false
  const launch = discovery ? polytokenLaunchRoots(host.getSettings()) : undefined
  const roots = destination.wslDistro
    ? await resolveWslSkillProviderRoots(destination.wslDistro, purpose, undefined, launch)
    : resolveEnvironmentSkillProviderRoots()
  if (discovery && !destination.wslDistro && process.platform !== 'win32') {
    // A literal config path needs no shell. Passive scans must not wait on a stalled login.
    const explicit =
      launch?.POLYTOKEN_CONFIG_PATH ||
      (launch?.POLYTOKEN_CONFIG_PATH === '' && launch.XDG_CONFIG_HOME !== undefined)
    const profile =
      !launch || explicit
        ? {}
        : await waitForPromiseWithSignal(
            refreshPolytokenProfile().then(polytokenHostProfile),
            destination.refresh ? undefined : AbortSignal.timeout(PASSIVE_PROFILE_WAIT_MS)
          ).catch(() => null)
    roots.polytoken = polytokenSkillRoot(profile, launch, destination.homeDirectory)
  }
  if (discovery && 'polytoken' in roots && !roots.polytoken) {
    console.warn('[skills] Cannot resolve Polytoken configuration; skipping its home skills.')
  }
  const config = host.getClaudeConfigDirectory?.(
    destination.wslDistro
      ? { runtime: 'wsl', wslDistro: destination.wslDistro }
      : { runtime: 'host' }
  )
  return withClaudeSkillProviderRoot(roots, config)
}

export async function resolveSkillDiscoveryProviderRoots(
  host: RuntimeSkillCommandHost,
  target: {
    kind: 'native-host' | 'wsl'
    distro?: string
  } & Pick<SkillDiscoveryTarget, 'sourceKinds' | 'refresh'>
) {
  const roots = await resolveSkillProviderRoots(
    host,
    {
      scope: 'global',
      homeDirectory: homedir(),
      refresh: target.refresh,
      sourceKinds: target.sourceKinds,
      ...(target.kind === 'wsl' && target.distro ? { wslDistro: target.distro } : {})
    },
    'discovery'
  )
  return target.kind === 'wsl'
    ? Object.fromEntries(
        Object.entries(roots).map(([provider, root]) => [provider, root && toLinuxPath(root)])
      )
    : roots
}

export function folderExecutionHostId(folder: {
  connectionId?: string | null
  executionHostId?: ExecutionHostId | null
}): ExecutionHostId {
  return (
    normalizeExecutionHostId(folder.executionHostId) ??
    getConnectionExecutionHostId(folder.connectionId)
  )
}

export function createSkillInstallAuthority(
  host: RuntimeSkillCommandHost
): SkillInstallDestinationAuthority {
  return {
    environmentId: host.getRuntimeId(),
    homeDirectory: homedir(),
    resolveWorktree: async (id) => {
      // Folder workspaces arrive as folderWorkspaceId, whose own host fence applies; repo rows cannot fence them.
      if (parseWorkspaceKey(id)?.type === 'folder') {
        return null
      }
      const repos = host
        .listRepos()
        .filter((candidate) => candidate.id === getRepoIdFromWorktreeId(id))
      const hostIds = new Set(repos.map((repo) => getRepoExecutionHostId(repo)))
      if (hostIds.size > 1) {
        throw new Error('skill-install-workspace-host-ambiguous')
      }
      if (hostIds.size === 1 && !hostIds.has(LOCAL_EXECUTION_HOST_ID)) {
        throw new Error('skill-install-ssh-dispatch-required')
      }
      // Let Git/I/O failures propagate rather than misreport a missing workspace.
      const worktree = await host.showManagedWorktree(`id:${id}`)
      if (worktree.id !== id) {
        return null
      }
      const projectRuntime = host.resolveProjectRuntimeForWorktree?.(id)
      return {
        id,
        path: worktree.path,
        ...(projectRuntime?.status === 'resolved' &&
        projectRuntime.runtime?.kind === 'wsl' &&
        projectRuntime.runtime.distro
          ? { wslDistro: projectRuntime.runtime.distro }
          : {})
      }
    },
    resolveFolderWorkspace: async (id) => {
      const workspaces = host.listFolderWorkspaces().filter((candidate) => candidate.id === id)
      if (workspaces.length > 1) {
        throw new Error('skill-install-workspace-host-ambiguous')
      }
      const workspace = workspaces[0]
      if (!workspace) {
        return null
      }
      if (folderExecutionHostId(workspace) !== LOCAL_EXECUTION_HOST_ID) {
        throw new Error('skill-install-ssh-dispatch-required')
      }
      const wsl = parseWslUncPath(workspace.folderPath)
      return { id, path: workspace.folderPath, ...(wsl ? { wslDistro: wsl.distro } : {}) }
    },
    resolveWsl: async (distro) => {
      const homeDirectory = process.platform === 'win32' ? await getWslHomeAsync(distro) : null
      return homeDirectory ? { homeDirectory } : null
    }
  }
}
