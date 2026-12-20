import { SETUP_AGENT_WAIT_TIMEOUT_SECONDS } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { projectGroupIdFromRepoId } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import { projectGroupHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import { isRepoOnCatalogHost } from '../../../../shared/execution-host/execution-host'
import { scopeHooksToRepoKind } from '../../../../shared/folder-workspaces/folder-workspace-hooks'
import { getSetupRunnerCommandPlatformForPath } from '../../../../shared/agent-launch/startup/setup-runner-command'
import type {
  RunApprovedWorktreeSetupArgs,
  RunApprovedWorktreeSetupResult
} from '../../../../shared/worktree/create-types'
import {
  getDefaultTabsLaunch,
  getEffectiveHooksFromConfig
} from '../../../workspace-hooks/effective-hook-config'
import { loadHooksAsync } from '../../../workspace-hooks/hooks'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithCommands
} from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  createSetupRunnerScript,
  resolveSetupRunnerShellAsync
} from '../../../workspace-hooks/worktree-runner-script'
import { getLocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import type { Worktree } from '../../../../shared/worktree/types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { WorktreeTerminalProvisioningArgs } from '../startup/runtime-worktree-terminal-provisioning'

type ApprovedSetupRuntime = {
  showManagedWorktree: (
    selector: string,
    requiredHostId?: undefined,
    options?: { matchFolders?: boolean }
  ) => Promise<Pick<Worktree, 'id' | 'repoId' | 'path' | 'displayName' | 'instanceId'>>
  requireStore: () => Pick<
    RuntimeStore,
    'getRepo' | 'getSettings' | 'getProjectGroups' | 'getWorktreeMetaForHost'
  >
  provisionManagedWorktreeTerminals: (
    args: WorktreeTerminalProvisioningArgs
  ) => Promise<{ failed?: true; setupTerminalHandle: string | null }>
  waitForSetupTerminalCompletion: (
    handle: string,
    signal: AbortSignal
  ) => Promise<{ exitCode: number | null }>
}

/**
 * Start setup and default-tab commands a create skipped, once the user approved this worktree's
 * own content. Re-hashes first, so only the approved bytes run.
 */
export async function runApprovedCreatedWorktreeSetup(
  runtime: ApprovedSetupRuntime,
  worktreeSelector: string,
  approvedSetupHash: string,
  options: { wslUserAct?: true } & Pick<RunApprovedWorktreeSetupArgs, 'desktopCreate'> = {}
): Promise<RunApprovedWorktreeSetupResult> {
  const worktree = await runtime.showManagedWorktree(worktreeSelector, undefined, {
    matchFolders: true
  })
  const store = runtime.requireStore()
  const groupId = projectGroupIdFromRepoId(worktree.repoId)
  const group = groupId
    ? store.getProjectGroups?.().find((entry) => entry.id === groupId)
    : undefined
  const storedRepo = groupId ? undefined : store.getRepo(worktree.repoId)
  const repo = group ? projectGroupHookOwner(group) : storedRepo
  const hooksRoot = group ? group.parentPath : worktree.path
  if (!repo || !hooksRoot || (isFolderRepo(repo) && !isRepoOnCatalogHost(repo))) {
    return { status: 'not_configured' }
  }
  const { desktopCreate } = options
  if (
    desktopCreate &&
    (group ||
      isFolderRepo(repo) ||
      !isRepoOnCatalogHost(repo) ||
      !desktopCreate.instanceId ||
      worktree.instanceId !== desktopCreate.instanceId)
  ) {
    return { status: 'not_configured' }
  }
  const yamlHooks = scopeHooksToRepoKind(repo, await loadHooksAsync(hooksRoot))
  const mismatch = checkCreatedWorktreeSetupTrust(repo, yamlHooks, 'run', { approvedSetupHash })
  if (mismatch) {
    return { status: 'mismatch', setupTrustMismatch: mismatch }
  }
  const setupScript = getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.setup
  const setup = setupScript
    ? await createSetupRunnerScript(
        repo,
        hooksRoot,
        setupScript,
        storedRepo ? getLocalProjectWorktreeGitOptions(store, storedRepo) : undefined,
        await resolveSetupRunnerShellAsync(store.getSettings()),
        yamlHooks?.setupAgentStartupPolicy,
        { worktreeId: worktree.id, displayName: worktree.displayName, workspacePath: worktree.path }
      )
    : undefined
  // The create already opened the command-less default tabs.
  const launch = getDefaultTabsLaunch(yamlHooks, repo, 'run')
  const defaultTabs = defaultTabsWithCommands(launch, desktopCreate?.reserveFirstTab)
  if (
    desktopCreate &&
    store.getWorktreeMetaForHost?.(worktree.id, 'local')?.instanceId !== desktopCreate.instanceId
  ) {
    return { status: 'not_configured' }
  }
  if (!setup && !defaultTabs) {
    return desktopCreate?.reserveFirstTab && launch?.tabs[0]?.command?.trim()
      ? { status: 'started' }
      : { status: 'not_configured' }
  }
  const wait = desktopCreate && setup?.waitForAgentStartup
  const provisioned = await runtime.provisionManagedWorktreeTerminals({
    worktreeSelector: `id:${worktree.id}`,
    worktreeId: worktree.id,
    worktreePath: worktree.path,
    ...(setup ? { setup: { ...setup, ...(group ? { cwd: hooksRoot } : {}) } } : {}),
    ...(defaultTabs ? { defaultTabs, defaultTabsBesideExisting: true as const } : {}),
    hasStartupTerminal: true,
    setupCommandPlatform: getSetupRunnerCommandPlatformForPath(
      setup?.runnerScriptPath ?? '',
      process.platform === 'win32' ? 'windows' : 'posix'
    ),
    ...(options.wslUserAct ? { wslUserAct: true as const } : {}),
    ...(desktopCreate
      ? {
          onBeforeProviderSpawn: () => {
            if (
              store.getWorktreeMetaForHost?.(worktree.id, 'local')?.instanceId !==
              desktopCreate.instanceId
            ) {
              throw new Error('Workspace changed before setup could start.')
            }
          }
        }
      : {}),
    ...(wait ? { observeSetupCompletion: true } : {})
  })
  if (provisioned.failed) {
    // An error reaches every client's existing failure handling; a new status would be ignored by older ones.
    throw new Error('Could not start the approved setup commands in this workspace.')
  }
  if (wait) {
    if (!provisioned.setupTerminalHandle) {
      throw new Error('Setup did not start.')
    }
    const { exitCode } = await runtime.waitForSetupTerminalCompletion(
      provisioned.setupTerminalHandle,
      AbortSignal.timeout(SETUP_AGENT_WAIT_TIMEOUT_SECONDS * 1000)
    )
    if (exitCode !== 0) {
      throw new Error('Setup did not complete successfully.')
    }
  }
  return { status: 'started' }
}
