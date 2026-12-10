import type {
  CreateWorktreeResult,
  SetupDecision,
  SetupTrustMismatch
} from '../../../../shared/worktree/create-types'
import type { WorkspaceHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SetupGitBashProbe } from '../../../pty/shell-startup/git-bash'
import { loadHooksAsync, runHook } from '../../../workspace-hooks/hooks'
import {
  createSetupRunnerScript,
  resolveSetupRunnerShellAsync
} from '../../../workspace-hooks/worktree-runner-script'
import {
  getDefaultTabsLaunch,
  getEffectiveHooksFromConfig,
  shouldRunSetupForCreate,
  type UnattendedSetupTrustContext
} from '../../../workspace-hooks/effective-hook-config'
import { getCommittedStoreTrustedOrcaHooks } from '../../client/mutate-trusted-orca-hooks'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithoutCommands,
  sharedSetupLacksApproval
} from '../../../workspace-hooks/created-worktree-setup-trust'
import type { HookWorkspaceIdentity } from '../../../workspace-hooks/setup-hook-env-vars'
import type { ShippedRepoHookSettings } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getDefaultRepoHookSettings } from '../../../../shared/workspace-setup/repo-hook-settings-defaults'
import { scopeHooksToRepoKind } from '../../../../shared/folder-workspaces/folder-workspace-hooks'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Build committed host setup trust from a RuntimeStore for callers that omit approval hashes. */
export function storeSetupTrustContext(store: RuntimeStore): UnattendedSetupTrustContext {
  return { trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store), repos: store.getRepos() }
}

/** One-shot merge for this create only; this host's own local setup script always wins over a client's. */
export function mergeShippedHookSettings(
  repo: WorkspaceHookOwner,
  shipped: ShippedRepoHookSettings | undefined
): WorkspaceHookOwner {
  if (
    !shipped?.scripts?.setup &&
    !shipped?.scripts?.archive &&
    !shipped?.setupRunPolicy &&
    !shipped?.commandSourcePolicy
  ) {
    return repo
  }
  if (repo.hookSettings?.scripts.setup?.trim()) {
    return repo
  }
  console.log(`[hooks] applying client-provided hook settings for repo ${repo.id} on this host`)
  const defaults = getDefaultRepoHookSettings()
  return {
    ...repo,
    hookSettings: {
      ...defaults,
      ...repo.hookSettings,
      scripts: {
        setup: shipped.scripts?.setup?.trim()
          ? shipped.scripts.setup
          : (repo.hookSettings?.scripts.setup ?? defaults.scripts.setup),
        archive: shipped.scripts?.archive?.trim()
          ? shipped.scripts.archive
          : (repo.hookSettings?.scripts.archive ?? defaults.scripts.archive)
      },
      ...(shipped.setupRunPolicy ? { setupRunPolicy: shipped.setupRunPolicy } : {}),
      // A shipped setup script is this host's only local one, so the client's effective policy
      // (unset resolves to local-only) must replace a host policy chosen for a repo without one.
      ...(shipped.scripts?.setup?.trim()
        ? {
            commandSourcePolicy: resolveHookCommandSourcePolicy(shipped.commandSourcePolicy, {
              hasLocalScript: true
            })
          }
        : shipped.commandSourcePolicy
          ? { commandSourcePolicy: shipped.commandSourcePolicy }
          : {})
    }
  }
}

/** Share setup decision between pre-add admission and post-add execution so allowed creates cannot fail after making the worktree. */
export function resolveRuntimeSetupDecision(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'runHooks' | 'setupDecision'>
): SetupDecision {
  return request.runHooks ? 'run' : (request.setupDecision ?? 'inherit')
}

export async function prepareRuntimeLocalWorktreeSetup(args: {
  request: Pick<
    RuntimeManagedWorktreeCreateArgs,
    'runHooks' | 'setupDecision' | 'approvedSetupHash' | 'approvedSetupHashes' | 'hookSettings'
  >
  repo: WorkspaceHookOwner
  worktreePath: string
  settings: ReturnType<RuntimeStore['getSettings']>
  runtimeTarget: { wslDistro?: string } | undefined
  gitBashProbe?: SetupGitBashProbe
  shouldUseSetupRunner: boolean
  warning?: string
  /** Committed host trust (or store to derive it from) used when a caller omits approval hashes. */
  trust?: UnattendedSetupTrustContext
  store?: RuntimeStore
  /** Required for folder workspaces, whose shared directory can't name the workspace. */
  identity?: HookWorkspaceIdentity
}): Promise<{
  setup?: CreateWorktreeResult['setup']
  defaultTabs?: CreateWorktreeResult['defaultTabs']
  warning?: string
  effectiveDecision: SetupDecision
  setupTrustMismatch?: SetupTrustMismatch
  lacksApproval: boolean
  hookFound: boolean
  shouldRunSetup: boolean
  didStartInProcessSetupHook: boolean
}> {
  const { request, repo: daemonRepo, worktreePath, settings } = args
  const repo = mergeShippedHookSettings(daemonRepo, request.hookSettings)
  let warning = args.warning
  let setup: CreateWorktreeResult['setup']
  const yamlHooks = scopeHooksToRepoKind(repo, await loadHooksAsync(worktreePath))
  // One parse feeds both the trust check and the runner, so approved bytes are the bytes that run.
  const hooks = getEffectiveHooksFromConfig(repo, yamlHooks)
  const effectiveDecision = resolveRuntimeSetupDecision(request)
  const setupTrustMismatch = checkCreatedWorktreeSetupTrust(
    repo,
    yamlHooks,
    effectiveDecision,
    request
  )
  const trust = args.trust ?? (args.store ? storeSetupTrustContext(args.store) : undefined)
  const lacksApproval = sharedSetupLacksApproval(repo, yamlHooks, effectiveDecision, request, trust)
  // Only approved content may run; unapproved shared setup fails closed.
  const runDecision = setupTrustMismatch || lacksApproval ? 'skip' : effectiveDecision
  if (setupTrustMismatch) {
    // Automations have no prompt to re-ask; the host log is their record of the skip.
    console.warn(`[hooks] setup skipped for ${worktreePath}: it differs from the approved content`)
  }
  if (lacksApproval) {
    const skipped = isFolderRepo(repo)
      ? 'orca.yaml setup skipped for this folder workspace because it was not approved; approve it in Orca or pass --setup run to run it.'
      : 'orca.yaml setup skipped because it was not approved; approve it in Orca or pass --setup run to run it.'
    warning = warning ? `${warning} Also ${skipped}` : skipped
  }
  let defaultTabs: CreateWorktreeResult['defaultTabs']
  try {
    const launch = getDefaultTabsLaunch(yamlHooks, repo, runDecision)
    // Approving the branch's commands opens the command tabs later.
    defaultTabs = setupTrustMismatch || lacksApproval ? defaultTabsWithoutCommands(launch) : launch
  } catch (error) {
    console.warn(`[hooks] default tab commands skipped for ${worktreePath}:`, error)
    defaultTabs = yamlHooks?.defaultTabs
      ? { tabs: yamlHooks.defaultTabs, runCommands: false }
      : undefined
  }
  let shouldRunSetup = false
  if (hooks?.scripts.setup) {
    try {
      shouldRunSetup = shouldRunSetupForCreate(repo, runDecision)
    } catch {
      // A new branch may introduce an unapproved hook; worktree already exists, so skip/warn below rather than fail the create.
    }
  }
  // An explicit run with no script on this host usually means the client's local Settings script never arrived.
  if (!hooks?.scripts.setup && runDecision === 'run') {
    const missing =
      'Setup did not run: no setup script is configured for this project on this host.'
    warning = warning ? `${warning} ${missing}` : missing
    console.warn(`[hooks] ${missing} (${worktreePath})`)
  }
  let didStartInProcessSetupHook = false
  if (shouldRunSetup && hooks?.scripts.setup) {
    if (args.shouldUseSetupRunner) {
      try {
        setup = await createSetupRunnerScript(
          repo,
          worktreePath,
          hooks.scripts.setup,
          args.runtimeTarget,
          await resolveSetupRunnerShellAsync(settings, process.platform, {
            gitBashProbe: args.gitBashProbe
          }),
          yamlHooks?.setupAgentStartupPolicy,
          args.identity
        )
      } catch (error) {
        console.error(`[hooks] Failed to prepare setup runner for ${worktreePath}:`, error)
        const failed = `Setup did not run: Orca could not write its setup file in ${worktreePath}.`
        warning = warning ? `${warning} Also ${failed}` : failed
      }
    } else {
      didStartInProcessSetupHook = true
      // Awaited so a failed hook reaches the result; a headless host has no terminal to show it in.
      try {
        const result = await runHook(
          'setup',
          worktreePath,
          repo,
          worktreePath,
          args.runtimeTarget,
          {
            identity: args.identity,
            hooks
          }
        )
        if (!result.success) {
          console.error(`[hooks] setup hook failed for ${worktreePath}:`, result.output)
          const failed = `Setup did not run: the setup hook failed in ${worktreePath}.`
          warning = warning ? `${warning} ${failed}` : failed
        }
      } catch (error) {
        console.error(`[hooks] setup hook failed for ${worktreePath}:`, error)
        const failed = `Setup did not run: the setup hook failed in ${worktreePath}.`
        warning = warning ? `${warning} ${failed}` : failed
      }
    }
  } else if (hooks?.scripts.setup && runDecision !== 'skip') {
    const skipped = `orca.yaml setup hook skipped for ${worktreePath}; pass --setup run to run it.`
    warning = warning ? `${warning} Also ${skipped}` : skipped
    console.warn(`[hooks] ${skipped}`)
  }
  return {
    ...(setup ? { setup } : {}),
    ...(defaultTabs ? { defaultTabs } : {}),
    ...(warning ? { warning } : {}),
    effectiveDecision,
    ...(setupTrustMismatch ? { setupTrustMismatch } : {}),
    lacksApproval,
    hookFound: Boolean(hooks?.scripts.setup),
    shouldRunSetup,
    didStartInProcessSetupHook
  }
}

export function buildRuntimeSetupReceipt(
  prepared: Awaited<ReturnType<typeof prepareRuntimeLocalWorktreeSetup>>,
  didSpawnSetup: boolean,
  terminalHandle: string | null | undefined
): NonNullable<CreateWorktreeResult['setupReceipt']> {
  const { effectiveDecision, hookFound, shouldRunSetup, setup } = prepared
  return {
    requested: effectiveDecision,
    hookFound,
    startupPolicy: setup?.waitForAgentStartup ? 'wait-for-setup' : 'start-immediately',
    state: !hookFound
      ? 'not_configured'
      : effectiveDecision === 'skip' || !shouldRunSetup
        ? 'skipped'
        : // The in-process setup hook already started; spawn_failed would strand retrying callers.
          didSpawnSetup || prepared.didStartInProcessSetupHook
          ? 'running'
          : 'spawn_failed',
    ...(terminalHandle ? { terminalHandle } : {}),
    ...(prepared.lacksApproval ? { unapprovedSharedSetupSkipped: true as const } : {})
  }
}
