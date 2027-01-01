import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { projectGroupHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { scopeHooksToRepoKind } from '#shared/folder-workspaces/folder-workspace-hooks'
import { getSetupRunnerCommandPlatformForPath } from '#shared/agent-launch/startup/setup-runner-command'
import type { RunApprovedWorktreeSetupResult } from '#shared/worktree/create-types'
import {
  getDefaultTabsLaunch,
  getEffectiveHooksFromConfig
} from '../../../workspace-hooks/effective-hook-config'
import { loadHooksAsync } from '../../../workspace-hooks/hooks'
import { refreshGitBashForConfiguredShell } from '../../../pty/shell-startup/git-bash'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithCommands
} from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  createSetupRunnerScript,
  resolveSetupRunnerShellAsync
} from '../../../workspace-hooks/worktree-runner-script'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { readResolvedWorktreeRepo } from '../catalog/resolved-worktree-repo'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'
import type { WorkspaceCreationsPart } from './workspace-creations-part'

type ApprovedSetupRuntime = {
  parts: {
    host: {
      requireStore: () => Pick<
        RuntimeStore,
        'getRepoForHost' | 'getRepoRegistrations' | 'getSettings' | 'getProjectGroups'
      >
    }
    catalog: Pick<WorkspaceLookups, 'showManagedWorktree'>
  }
}

/**
 * Start setup and default-tab commands a create skipped, once the user approved this worktree's
 * own content. Re-hashes first, so only the approved bytes run.
 */
export async function runApprovedCreatedWorktreeSetup(
  runtime: ApprovedSetupRuntime,
  workspaceCreation: Pick<WorkspaceCreationsPart, 'provisionManagedWorktreeTerminals'>,
  worktreeSelector: string,
  approvedSetupHash: string,
  options: { wslUserAct?: true } = {}
): Promise<RunApprovedWorktreeSetupResult> {
  const worktree = await runtime.parts.catalog.showManagedWorktree(worktreeSelector, undefined, {
    matchFolders: true
  })
  const store = runtime.parts.host.requireStore()
  const groupId = projectGroupIdFromRepoId(worktree.repoId)
  const group = groupId ? store.getProjectGroups().find((entry) => entry.id === groupId) : undefined
  const storedRepo = groupId ? undefined : readResolvedWorktreeRepo(store, worktree)
  const repo = group ? projectGroupHookOwner(group) : storedRepo
  const hooksRoot = group ? group.parentPath : worktree.path
  if (!repo || !hooksRoot || !isRepoOnCatalogHost(repo)) {
    return { status: 'not_configured' }
  }
  const yamlHooks = scopeHooksToRepoKind(repo, await loadHooksAsync(hooksRoot))
  const mismatch = checkCreatedWorktreeSetupTrust(repo, yamlHooks, 'run', { approvedSetupHash })
  if (mismatch) {
    return { status: 'mismatch', setupTrustMismatch: mismatch }
  }
  const setupScript = getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.setup
  const settings = store.getSettings()
  const gitBashProbe = await refreshGitBashForConfiguredShell(settings.terminalWindowsShell)
  const setup = setupScript
    ? await createSetupRunnerScript(
        repo,
        hooksRoot,
        setupScript,
        storedRepo ? getLocalProjectWorktreeGitOptions(store, storedRepo) : undefined,
        await resolveSetupRunnerShellAsync(settings, process.platform, { gitBashProbe }),
        yamlHooks?.setupAgentStartupPolicy,
        { worktreeId: worktree.id, displayName: worktree.displayName, workspacePath: worktree.path }
      )
    : undefined
  // The create already opened the command-less default tabs.
  const defaultTabs = defaultTabsWithCommands(getDefaultTabsLaunch(yamlHooks, repo, 'run'))
  if (!setup && !defaultTabs) {
    return { status: 'not_configured' }
  }
  const provisioned = await workspaceCreation.provisionManagedWorktreeTerminals({
    worktreeSelector: worktree.identity?.key
      ? `identity:${worktree.identity.key}`
      : worktreeSelector,
    worktreeId: worktree.id,
    worktreePath: worktree.path,
    ...(setup ? { setup: { ...setup, ...(group ? { cwd: hooksRoot } : {}) } } : {}),
    ...(defaultTabs ? { defaultTabs, defaultTabsBesideExisting: true as const } : {}),
    hasStartupTerminal: true,
    setupCommandPlatform: getSetupRunnerCommandPlatformForPath(
      setup?.runnerScriptPath ?? '',
      process.platform === 'win32' ? 'windows' : 'posix'
    ),
    ...options
  })
  if (provisioned.failed) {
    // An error reaches every client's existing failure handling; a new status would be ignored by older ones.
    throw new Error('Could not start the approved setup commands in this workspace.')
  }
  return { status: 'started' }
}
