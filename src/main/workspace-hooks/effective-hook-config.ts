import { getDefaultRepoHookSettings } from '../../shared/workspace-setup/repo-hook-settings-defaults'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import {
  approvedOrcaHookContentHashes,
  canUseRepoWideTrust
} from '../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import type {
  HookCommandSourcePolicy,
  OrcaHooks,
  PersistedTrustedOrcaHooks,
  SetupRunPolicy
} from '../../shared/workspace-setup/orca-yaml-hook-types'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SetupDecision } from '../../shared/worktree/create-types'
import type { SetupHooksCreateSource } from '../../shared/worktree/setup-hooks-create-source'
import type { WorktreeDefaultTabsLaunch } from '../../shared/worktree/creation/launch-types'

function getEffectiveHookScript(
  yamlScript: string | undefined,
  localScript: string | undefined,
  policy: HookCommandSourcePolicy
): string | undefined {
  const shared = yamlScript?.trim()
  const local = localScript?.trim()

  if (policy === 'local-only') {
    return local || undefined
  }

  if (policy === 'run-both') {
    return [shared, local].filter(Boolean).join('\n') || undefined
  }

  return shared || undefined
}

export function getEffectiveHooksFromConfig(
  repo: WorkspaceHookOwner,
  yamlHooks: OrcaHooks | null
): OrcaHooks | null {
  const localSetup = repo.hookSettings?.scripts.setup
  const localArchive = repo.hookSettings?.scripts.archive
  const rawPolicy = repo.hookSettings?.commandSourcePolicy
  const setupPolicy = resolveHookCommandSourcePolicy(rawPolicy, {
    hasLocalScript: Boolean(localSetup?.trim())
  })
  const archivePolicy = resolveHookCommandSourcePolicy(rawPolicy, {
    hasLocalScript: Boolean(localArchive?.trim())
  })
  const setup = getEffectiveHookScript(yamlHooks?.scripts.setup, localSetup, setupPolicy)
  const archive = getEffectiveHookScript(yamlHooks?.scripts.archive, localArchive, archivePolicy)

  if (!setup && !archive) {
    return null
  }

  // The source policy arbitrates between committed orca.yaml and local Settings.
  return {
    scripts: {
      ...(setup ? { setup } : {}),
      ...(archive ? { archive } : {})
    }
  }
}

export function getEffectiveSetupRunPolicy(repo: WorkspaceHookOwner): SetupRunPolicy {
  return repo.hookSettings?.setupRunPolicy ?? getDefaultRepoHookSettings().setupRunPolicy!
}

export function shouldRunSetupForCreate(
  repo: WorkspaceHookOwner,
  decision: SetupDecision = 'inherit'
): boolean {
  if (decision === 'run') {
    return true
  }
  if (decision === 'skip') {
    return false
  }

  const policy = getEffectiveSetupRunPolicy(repo)
  if (policy === 'ask') {
    throw new Error('Setup decision required for this repository')
  }

  return policy === 'run-by-default'
}

export type UnattendedSetupLaunch = {
  decision: Extract<SetupDecision, 'run' | 'skip'>
  approvedSetupHashes?: string[]
  /** True when the start's own `--setup run` approved the first of those hashes. */
  approvedByRequest?: true
  /** True when shared orca.yaml hooks were skipped solely because this repo has no recorded approval. */
  skippedUnapprovedSharedHooks?: true
}

export type UnattendedSetupTrustContext = {
  trustedOrcaHooks?: PersistedTrustedOrcaHooks
  repos?: readonly { id: string }[]
}

/** Unattended creates (orchestration workers) cannot prompt to approve repo-supplied orca.yaml hooks.
 *  Run shared hooks automatically only when the user already approved them (always-trust or hash-matched),
 *  and always run user-configured local-only setup scripts when the project policy allows it. */
export function resolveUnattendedSetupLaunch(
  repo: WorkspaceHookOwner,
  requested?: SetupDecision,
  trust?: UnattendedSetupTrustContext
): UnattendedSetupLaunch {
  if (requested === 'run' || requested === 'skip') {
    return { decision: requested }
  }
  if (getEffectiveSetupRunPolicy(repo) !== 'run-by-default') {
    return { decision: 'skip' }
  }
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
  })
  if (policy === 'local-only') {
    return { decision: 'run' }
  }
  const trustedHooks = trust?.trustedOrcaHooks
  if (trustedHooks) {
    if (canUseRepoWideTrust(trustedHooks, trust?.repos ?? [repo], repo.id)) {
      return { decision: 'run' }
    }
    const approvedSetupHashes = approvedOrcaHookContentHashes(trustedHooks, repo.id, 'setup')
    if (approvedSetupHashes.length > 0) {
      return { decision: 'run', approvedSetupHashes }
    }
  }
  return { decision: 'skip', skippedUnapprovedSharedHooks: true }
}

export function resolveUnattendedSetupDecision(
  repo: WorkspaceHookOwner,
  requested?: SetupDecision,
  trust?: UnattendedSetupTrustContext
): Extract<SetupDecision, 'run' | 'skip'> {
  return resolveUnattendedSetupLaunch(repo, requested, trust).decision
}

/** Safely read persisted hook trust from a runtime service; fails closed when UI state is unavailable. */
export function readUnattendedSetupTrustContext(runtime: {
  getCommittedTrustedOrcaHooks?: () => PersistedTrustedOrcaHooks
  getUIState?: () => { trustedOrcaHooks?: PersistedTrustedOrcaHooks }
  listRepos?: () => readonly { id: string }[]
}): UnattendedSetupTrustContext | undefined {
  try {
    const trustedOrcaHooks =
      runtime.getCommittedTrustedOrcaHooks?.() ?? runtime.getUIState?.()?.trustedOrcaHooks
    if (!trustedOrcaHooks) {
      return undefined
    }
    return { trustedOrcaHooks, repos: runtime.listRepos?.() }
  } catch {
    return undefined
  }
}

type WorkerSetupRuntime = Parameters<typeof readUnattendedSetupTrustContext>[0] & {
  getRepoHooks: (
    repoSelector: string,
    options: { createSource: SetupHooksCreateSource }
  ) => Promise<{ hasHooksFile: boolean; setupTrust?: { contentHash: string } }>
}

/** An explicit `--setup run` approves the setup its base holds now, as `worktree create` does. */
export async function resolveWorkerSetupLaunch(
  runtime: WorkerSetupRuntime,
  repo: WorkspaceHookOwner,
  request: {
    repoSelector: string
    baseBranch?: string
    setup?: SetupDecision
    setupSource?: string
  }
): Promise<UnattendedSetupLaunch> {
  const trust = readUnattendedSetupTrustContext(runtime)
  const launch = resolveUnattendedSetupLaunch(repo, request.setup, trust)
  // Older coordinators send `run` for a start whose caller chose nothing.
  if (request.setup !== 'run' || request.setupSource === 'orchestration_default') {
    return launch
  }
  const trustedHooks = trust?.trustedOrcaHooks ?? {}
  if (canUseRepoWideTrust(trustedHooks, trust?.repos ?? [repo], repo.id)) {
    return launch
  }
  try {
    const { setupTrust } = await runtime.getRepoHooks(request.repoSelector, {
      createSource: { kind: 'base', baseBranch: request.baseBranch }
    })
    if (!setupTrust) {
      return launch
    }
    const earlier = approvedOrcaHookContentHashes(trustedHooks, repo.id, 'setup')
    return {
      ...launch,
      approvedSetupHashes: [setupTrust.contentHash, ...earlier],
      approvedByRequest: true
    }
  } catch {
    // Commands nobody could read stay unapproved; the host's own trust decides.
    return launch
  }
}

export function formatUnattendedSetupSkipWarning(args: {
  approvedByRequest?: boolean
  hookFound?: boolean
  state?: string
  setupTrustMismatch?: boolean
  skippedUnapprovedSharedHooks?: boolean
}): string | undefined {
  // Check mismatch first so command-only defaultTabs mismatches warn even without scripts.setup.
  if (args.setupTrustMismatch && args.approvedByRequest) {
    return "Project setup hook in orca.yaml was skipped because the new worktree's commands differ from the ones --setup run approved; review them in that worktree, then run them there or approve them in Orca."
  }
  if (args.setupTrustMismatch) {
    return 'Project setup hook in orca.yaml was skipped because its content changed since last approval; re-approve it in Orca or pass --setup run.'
  }
  if (!args.hookFound || args.state !== 'skipped') {
    return undefined
  }
  if (args.skippedUnapprovedSharedHooks) {
    return 'Project setup hook in orca.yaml was skipped because it has not been approved for this repository; approve it in Orca or pass --setup run.'
  }
  return undefined
}

export function getDefaultTabsLaunch(
  hooks: OrcaHooks | null,
  repo: WorkspaceHookOwner,
  decision: SetupDecision = 'inherit'
): WorktreeDefaultTabsLaunch | undefined {
  const tabs = hooks?.defaultTabs ?? []
  if (tabs.length === 0) {
    return undefined
  }
  const hasCommands = tabs.some((tab) => Boolean(tab.command?.trim()))
  const sharedCommandPolicy = resolveHookCommandSourcePolicy(
    repo.hookSettings?.commandSourcePolicy,
    {
      hasLocalScript: Boolean(repo.hookSettings?.scripts.setup?.trim())
    }
  )
  // Local-only repos may inherit tab styling, but must not run shared commands.
  const canRunSharedCommands = sharedCommandPolicy !== 'local-only'
  const runCommands =
    hasCommands && canRunSharedCommands ? shouldRunSetupForCreate(repo, decision) : false
  return { tabs, runCommands }
}
