import { withRequestedStartupPolicy } from '#shared/workspace-setup/repo-hook-settings-defaults'
import type {
  CreateWorktreeResult,
  SetupDecision,
  SetupTrustMismatch
} from '../../../../shared/worktree/create-types'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { getCommittedStoreTrustedOrcaHooks } from '../../../runtime/client/mutate-trusted-orca-hooks'
import {
  buildChainedTaskFolderSetupScript,
  resolveTrustedCompanionSetupSteps
} from '../../../runtime/workspaces/task-folder/companion-setup-script'
import {
  checkCreatedWorktreeSetupTrust,
  defaultTabsWithoutCommands,
  sharedSetupLacksApproval
} from '../../../workspace-hooks/created-worktree-setup-trust'
import {
  getDefaultTabsLaunch,
  getEffectiveHooksFromConfig,
  shouldRunSetupForCreate
} from '../../../workspace-hooks/effective-hook-config'
import { getHookWslContext } from '../../../workspace-hooks/hook-runtime-target'
import { loadHooksAsync } from '../../../workspace-hooks/hooks'
import {
  createSetupRunnerScript,
  resolveSetupRunnerShellAsync,
  resolveSetupScriptRunner
} from '../../../workspace-hooks/worktree-runner-script'
import type { MaterializedTaskFolder } from '../worktree-create-task-folder'
import type { LocalWorktreeCreate } from './local-create-context'

/** Where setup runs: the path asked for, and the one Git registered. */
type CreatedCheckout = {
  worktreePath: string
  createdPath: string
  taskFolder: MaterializedTaskFolder | null
}

export type PreparedLocalSetup = {
  setup: CreateWorktreeResult['setup']
  defaultTabs: CreateWorktreeResult['defaultTabs']
  trustMismatch: SetupTrustMismatch | undefined
  approvalWarning: string | undefined
  companionWarnings: string[]
}

/** Created branch hooks are authoritative; benign divergence from primary must not disable setup (#1280). */
export function prepareLocalCreateSetup(
  create: LocalWorktreeCreate,
  checkout: CreatedCheckout
): Promise<PreparedLocalSetup> {
  const { args, repo, store } = create
  return create.timing.time('prepare_setup', async () => {
    const yamlHooks = await loadHooksAsync(checkout.worktreePath)
    const anchorScript = getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.setup
    const trustMismatch = checkCreatedWorktreeSetupTrust(repo, yamlHooks, args.setupDecision, args)
    const lacksApproval = sharedSetupLacksApproval(repo, yamlHooks, args.setupDecision, args, {
      trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store),
      repos: store.getRepos()
    })
    const isUnapproved = Boolean(trustMismatch) || lacksApproval
    // Only the approved content may run; the client re-prompts with the branch's.
    const setupDecision = isUnapproved ? 'skip' : args.setupDecision
    const prepared: PreparedLocalSetup = {
      setup: undefined,
      defaultTabs: resolveDefaultTabs(create, checkout, yamlHooks, setupDecision, isUnapproved),
      trustMismatch,
      approvalWarning: lacksApproval
        ? 'orca.yaml setup skipped because it was not approved; approve it in Orca or pass --setup run to run it.'
        : undefined,
      companionWarnings: []
    }
    if (
      !isUnapproved &&
      (anchorScript || checkout.taskFolder) &&
      setupRunsForCreate(create, checkout, setupDecision)
    ) {
      try {
        prepared.setup = await createSetupRunner(create, checkout, {
          anchorScript,
          setupDecision,
          startupPolicy: yamlHooks?.setupAgentStartupPolicy,
          companionWarnings: prepared.companionWarnings
        })
      } catch (error) {
        console.error(`[hooks] Failed to prepare setup runner for ${checkout.worktreePath}:`, error)
      }
    }
    return prepared
  })
}

function resolveDefaultTabs(
  { repo }: LocalWorktreeCreate,
  { worktreePath }: CreatedCheckout,
  yamlHooks: OrcaHooks | null,
  setupDecision: SetupDecision | undefined,
  isUnapproved: boolean
): CreateWorktreeResult['defaultTabs'] {
  try {
    const launch = getDefaultTabsLaunch(yamlHooks, repo, setupDecision)
    // Approving the branch's commands opens the command tabs later.
    return isUnapproved ? defaultTabsWithoutCommands(launch) : launch
  } catch (error) {
    // Unapproved target-branch tab commands may create tabs but must not execute.
    console.warn(`[hooks] default tab commands skipped for ${worktreePath}:`, error)
    return yamlHooks?.defaultTabs ? { tabs: yamlHooks.defaultTabs, runCommands: false } : undefined
  }
}

function setupRunsForCreate(
  { repo }: LocalWorktreeCreate,
  { worktreePath }: CreatedCheckout,
  setupDecision: SetupDecision | undefined
): boolean {
  try {
    return shouldRunSetupForCreate(repo, setupDecision)
  } catch (error) {
    console.warn(`[hooks] setup hook skipped for ${worktreePath}:`, error)
    return false
  }
}

/** Main generates setup scripts without executing them; generation failure leaves the created workspace usable. */
async function createSetupRunner(
  create: LocalWorktreeCreate,
  { worktreePath, createdPath, taskFolder }: CreatedCheckout,
  {
    anchorScript,
    setupDecision,
    startupPolicy,
    companionWarnings
  }: {
    anchorScript: string | undefined
    setupDecision: SetupDecision | undefined
    startupPolicy: OrcaHooks['setupAgentStartupPolicy']
    /** Appended to, so the warnings survive a runner that fails after them. */
    companionWarnings: string[]
  }
): Promise<CreateWorktreeResult['setup']> {
  const { args, repo, store } = create
  const [gitOptions] = create.gitOptionArgs
  const setupShell = await resolveSetupRunnerShellAsync(create.settings)
  const companionSetup = taskFolder
    ? await resolveTrustedCompanionSetupSteps({
        anchorRepo: repo,
        anchorCheckoutPath: createdPath,
        members: taskFolder.members,
        setupDecision,
        approvals: args.companionSetupApprovals,
        getCommittedTrust: () => ({
          repos: store.getRepos(),
          trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store)
        })
      })
    : { steps: [] }
  if (companionSetup.unapprovedMembers?.length) {
    companionWarnings.push(
      `Skipped unapproved orca.yaml setup for ${companionSetup.unapprovedMembers.join(', ')}. Review setup in each linked repository before running it.`
    )
  }
  if (companionSetup.skippedByPolicy?.length) {
    companionWarnings.push(
      `Setup is not automatic for ${companionSetup.skippedByPolicy.join(', ')}. Run setup in each linked repository if needed.`
    )
  }
  // Companion paths are baked into the script before the runner is written.
  const wsl =
    companionSetup.steps.length > 0
      ? await getHookWslContext(worktreePath, gitOptions, [
          repo.path,
          ...companionSetup.steps.flatMap((step) => [step.sourcePath, step.checkoutPath])
        ])
      : null
  const setupScript = buildChainedTaskFolderSetupScript({
    anchorRepo: repo,
    anchorScript,
    companionSteps: companionSetup.steps,
    resolveRunner: (script) => resolveSetupScriptRunner(script, wsl, setupShell)
  })
  return setupScript
    ? createSetupRunnerScript(
        withRequestedStartupPolicy(repo, args.setupAgentStartupPolicy),
        worktreePath,
        setupScript,
        wsl ?? gitOptions,
        setupShell,
        startupPolicy
      )
    : undefined
}
