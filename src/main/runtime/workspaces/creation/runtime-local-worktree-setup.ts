import type {
  CreateWorktreeResult,
  SetupDecision,
  SetupTrustMismatch
} from '../../../../shared/worktree/create-types'
import type { WorkspaceHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SetupGitBashProbe } from '../../../pty/shell-startup/git-bash'
import { getEffectiveHooksAsync, loadHooksAsync, runHook } from '../../../workspace-hooks/hooks'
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
import { mergeShippedHookSettings } from '../../../../shared/workspace-setup/hooks/merge-shipped-hook-settings'
import { WorktreeCreateSetupChoiceRefusedError } from './worktree-create-setup-choice-refusal'
import { scopeHooksToRepoKind } from '../../../../shared/folder-workspaces/folder-workspace-hooks'
import type { Repo } from '../../../../shared/repository/repo-types'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Build committed host setup trust from a RuntimeStore for callers that omit approval hashes. */
export function storeSetupTrustContext(store: RuntimeStore): UnattendedSetupTrustContext {
  return { trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store), repos: store.getRepos() }
}

/** Share setup decision between pre-add admission and post-add execution so allowed creates cannot fail after making the worktree. */
export function resolveRuntimeSetupDecision(
  request: Pick<RuntimeManagedWorktreeCreateArgs, 'runHooks' | 'setupDecision'>
): SetupDecision {
  return request.runHooks ? 'run' : (request.setupDecision ?? 'inherit')
}

/** Resolve ask setup before Git work; checking after add formerly orphaned refused worktrees. */
export async function assertRuntimeSetupAdmitted(
  repo: Repo,
  request: RuntimeManagedWorktreeCreateArgs
): Promise<void> {
  // Admit against the same merged settings the setup step will run with.
  const admissionRepo = mergeShippedHookSettings(repo, request.hookSettings)
  if (!(await getEffectiveHooksAsync(admissionRepo))?.scripts.setup) {
    return
  }
  try {
    shouldRunSetupForCreate(admissionRepo, resolveRuntimeSetupDecision(request))
  } catch (error) {
    if (error instanceof Error && error.message === 'Setup decision required for this repository') {
      throw new WorktreeCreateSetupChoiceRefusedError(error.message, { cause: error })
    }
    throw error
  }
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
  inProcessSetupOutcome?: 'succeeded' | 'failed'
}> {
  const { request, repo: daemonRepo, worktreePath, settings } = args
  const repo = mergeShippedHookSettings(daemonRepo, request.hookSettings)
  if (repo !== daemonRepo) {
    console.log(`[hooks] applying client-provided hook settings for repo ${repo.id} on this host`)
  }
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
  let inProcessSetupOutcome: 'succeeded' | 'failed' | undefined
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
        inProcessSetupOutcome = result.success ? 'succeeded' : 'failed'
        if (!result.success) {
          console.error(`[hooks] setup hook failed for ${worktreePath}:`, result.output)
          const failed = `Setup did not run: the setup hook failed in ${worktreePath}.`
          warning = warning ? `${warning} ${failed}` : failed
        }
      } catch (error) {
        inProcessSetupOutcome = 'failed'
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
    didStartInProcessSetupHook,
    ...(inProcessSetupOutcome ? { inProcessSetupOutcome } : {})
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
        : // The in-process hook already finished; spawn_failed would strand retrying callers.
          (prepared.inProcessSetupOutcome ??
          (didSpawnSetup || prepared.didStartInProcessSetupHook ? 'running' : 'spawn_failed')),
    ...(terminalHandle ? { terminalHandle } : {}),
    ...(prepared.lacksApproval ? { unapprovedSharedSetupSkipped: true as const } : {})
  }
}
