import { findHookRepo, hookRepoOwnerHostId } from './hook-owner-resolution'
import { projectGroupHookTrustKey } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { AppState } from '@/store/types'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import { reposForPairedHookTrustHost } from './remote-orca-hook-trust'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { getSetupTrustContent } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import { hashOrcaHookScript } from './orca-hook-trust'
import {
  canUseRepoWideTrust,
  type OrcaHookTrustKind
} from '../../../../shared/workspace-setup/hooks/orca-hook-trust-entries'
import { getVmRecipeTrustContent } from './vm-recipe-trust-content'
import type { SetupHooksCreateSource } from '../../../../shared/worktree/setup-hooks-create-source'
import { getIssueCommandTrustContent, isUserOwnedIssueCommand } from './issue-command-trust-content'
import {
  confirmIssueCommandReadResult,
  readRuntimeIssueCommandForTrust,
  type ConfirmedRuntimeIssueCommand
} from './issue-command-confirmation'
export type { ConfirmedRuntimeIssueCommand } from './issue-command-confirmation'
import {
  checkRuntimeHooks,
  checkRuntimeGroupHooks,
  readRuntimeIssueCommand
} from '@/runtime/repo-hooks/runtime-hooks-client'
import { enqueueTrustPrompt } from './hook-trust-prompt-queue'
import {
  confirmScriptContent,
  HOOK_TRUST_ABORTED,
  isDesktopHookRepoTrusted,
  raceHookTrustAbort,
  readPairedTrustOrSkip,
  skipHookApproval,
  RUN_ANY,
  type HookTrustApproval,
  type HookTrustContext,
  type SkippedSetupReview
} from './hook-script-confirmation'
export type { HookTrustApproval, SkippedSetupReview } from './hook-script-confirmation'
import {
  getRepoExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

const NEVER_CANCEL_TRUST_CHECK = (): boolean => false

export async function readAndConfirmRuntimeIssueCommand(
  state: AppState,
  repoId: string,
  hostId: ExecutionHostId,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  context: HookTrustContext = 'workspace'
): Promise<ConfirmedRuntimeIssueCommand> {
  const result = await readRuntimeIssueCommandForTrust(state, repoId, hostId)
  return enqueueTrustPrompt(async () => ({
    result,
    template: getIssueCommandTrustContent(result),
    trustDecision: await confirmIssueCommandReadResult(
      state,
      repoId,
      hostId,
      result,
      isCancelled,
      context
    )
  }))
}

export async function ensureHooksConfirmed(
  ...args: Parameters<typeof ensureHooksApproved>
): Promise<'run' | 'skip'> {
  return (await ensureHooksApproved(...args)).decision
}

/**
 * Re-prompt with setup content that a create or automation run skipped because it differs from
 * what was approved. Always trust approves the repo; Run once leaves trust unchanged.
 */
export function confirmCreatedWorktreeSetupContent(
  getState: () => AppState,
  repoId: string,
  scriptContent: string,
  hostId?: ExecutionHostId,
  review: SkippedSetupReview = 'created-branch',
  context: HookTrustContext = review === 'automation' ? 'automation' : 'workspace'
): Promise<HookTrustApproval> {
  return enqueueTrustPrompt(async () => {
    const paired = await readPairedTrustOrSkip(hostId)
    if (paired.skip) {
      return paired.skip
    }
    const approval = await confirmScriptContent(
      getState(),
      repoId,
      'setup',
      scriptContent,
      hostId,
      undefined,
      undefined,
      review,
      context,
      hostId,
      paired.trust,
      paired.pairing
    )
    // Repo-wide trust approves any content, but the host runs only content it can match.
    return approval.decision === 'run' && approval.approvedContentHash === undefined
      ? {
          decision: 'run',
          approvedContentHash: await hashOrcaHookScript(scriptContent),
          repoWideTrusted: true
        }
      : approval
  })
}

/** Prompt to review and approve a repo's orca.yaml script from a post-delete toast or settings. */
export function reviewOrcaYamlApproval(
  getState: () => AppState,
  repoId: string,
  scriptKind: 'setup' | 'archive',
  hostId?: ExecutionHostId,
  review: Extract<SkippedSetupReview, 'deleted-archive' | 'settings'> = 'settings',
  runtimeOwnerEnvironmentId?: string | null,
  signal?: AbortSignal
): Promise<HookTrustApproval> {
  return enqueueTrustPrompt(async () => {
    if (signal?.aborted) {
      return skipHookApproval('cancelled')
    }
    const state = getState()
    const group = state.projectGroups.find((entry) => projectGroupHookTrustKey(entry) === repoId)
    let resolvedHostId: ExecutionHostId
    let scriptContent: string
    let paired: Awaited<ReturnType<typeof readPairedTrustOrSkip>>
    try {
      resolvedHostId = hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId)
      if (!findHookRepo(state, repoId, resolvedHostId)) {
        return skipHookApproval('inspection-failed')
      }
      paired = await readPairedTrustOrSkip(resolvedHostId, signal)
      if (paired.skip) {
        return paired.skip
      }
      const trustRepos = [...reposForPairedHookTrustHost(state.repos, resolvedHostId)]
      const effectiveTrust = paired.trust ?? state.trustedOrcaHooks
      const alreadyTrusted =
        review === 'settings' || paired.trust !== undefined
          ? canUseRepoWideTrust(effectiveTrust, trustRepos, repoId)
          : isDesktopHookRepoTrusted(
              { ...state, repos: trustRepos, trustedOrcaHooks: effectiveTrust },
              repoId,
              'workspace',
              scriptKind,
              resolvedHostId
            )
      if (alreadyTrusted) {
        return RUN_ANY
      }
      const result = await raceHookTrustAbort(
        group
          ? checkRuntimeGroupHooks(getRepoExecutionHostId(group), group.id)
          : checkRuntimeHooks(resolvedHostId, repoId, {}),
        signal
      )
      if (result === HOOK_TRUST_ABORTED || signal?.aborted) {
        return skipHookApproval('cancelled')
      }
      if (paired.pairing && !paired.pairing.isCurrent()) {
        return skipHookApproval('inspection-failed')
      }
      // Why: malformed or empty orca.yaml returns status='ok' with hasHooks=true, hooks=null; fail closed on Approve.
      if (result.status === 'error' || (result.hasHooks && !result.hooks)) {
        return skipHookApproval('inspection-failed')
      }
      const yamlHooks = (result.hooks as OrcaHooks | null) ?? null
      scriptContent =
        scriptKind === 'setup'
          ? getSetupTrustContent(yamlHooks)
          : (yamlHooks?.scripts?.archive ?? '').trim()
    } catch {
      return skipHookApproval('inspection-failed')
    }
    const latest = getState()
    // Why: if the captured owner disappeared mid-read, confirming could trust a same-ID repo on another host.
    return !findHookRepo(latest, repoId, resolvedHostId)
      ? skipHookApproval('inspection-failed')
      : confirmScriptContent(
          latest,
          repoId,
          scriptKind,
          scriptContent,
          resolvedHostId,
          undefined,
          signal,
          review,
          'workspace',
          resolvedHostId,
          paired.trust,
          paired.pairing
        )
  })
}

export async function ensureHooksApproved(
  // Read current trust when dequeued so earlier prompts’ decisions apply.
  stateOrGetter: AppState | (() => AppState),
  repoId: string,
  scriptKind: OrcaHookTrustKind,
  hostId?: ExecutionHostId,
  runtimeOwnerEnvironmentId?: string | null,
  isCancelled: () => boolean = NEVER_CANCEL_TRUST_CHECK,
  signal?: AbortSignal,
  /** Setup for a create: read orca.yaml at the ref it checks out, not the project checkout. */
  createSource?: SetupHooksCreateSource,
  context: HookTrustContext = 'workspace',
  review?: 'automation'
): Promise<HookTrustApproval> {
  return enqueueTrustPrompt(async () => {
    if (isCancelled() || signal?.aborted) {
      return skipHookApproval('cancelled')
    }
    const state = typeof stateOrGetter === 'function' ? stateOrGetter() : stateOrGetter
    const group =
      scriptKind === 'issueCommand'
        ? undefined
        : state.projectGroups.find((entry) => projectGroupHookTrustKey(entry) === repoId)
    let inspectedHostId: ExecutionHostId
    try {
      inspectedHostId = group
        ? getRepoExecutionHostId(group)
        : hookRepoOwnerHostId(state, repoId, hostId, runtimeOwnerEnvironmentId)
    } catch {
      return skipHookApproval('inspection-failed')
    }
    const paired = await readPairedTrustOrSkip(inspectedHostId, signal, isCancelled)
    if (paired.skip) {
      return paired.skip
    }
    const trustRepos = [...reposForPairedHookTrustHost(state.repos, inspectedHostId)]
    const alreadyTrusted = paired.trust
      ? canUseRepoWideTrust(paired.trust, trustRepos, repoId)
      : isDesktopHookRepoTrusted(
          { ...state, repos: trustRepos },
          repoId,
          context,
          scriptKind,
          inspectedHostId
        )
    if (alreadyTrusted) {
      return RUN_ANY
    }

    let scriptContent = ''
    try {
      if (scriptKind === 'issueCommand') {
        const result = await readRuntimeIssueCommand(inspectedHostId, repoId, {
          wakeWslDistro: true
        })
        if (paired.pairing && !paired.pairing.isCurrent()) {
          return skipHookApproval('inspection-failed')
        }
        if (isUserOwnedIssueCommand(result) || result.source === 'none') {
          return RUN_ANY
        }
        if (result.status === 'error') {
          return skipHookApproval('inspection-failed')
        }
        scriptContent = getIssueCommandTrustContent(result)
      } else {
        const repo = findHookRepo(state, repoId, inspectedHostId)
        const localScript = repo?.hookSettings?.scripts?.[scriptKind]?.trim()
        const sourcePolicy = resolveHookCommandSourcePolicy(
          repo?.hookSettings?.commandSourcePolicy,
          { hasLocalScript: Boolean(localScript) }
        )
        if (sourcePolicy === 'local-only') {
          return RUN_ANY
        }
        const options = scriptKind === 'setup' && createSource ? { createSource } : {}
        const result = group
          ? await checkRuntimeGroupHooks(inspectedHostId, group.id)
          : await checkRuntimeHooks(inspectedHostId, repoId, options)
        if (paired.pairing && !paired.pairing.isCurrent()) {
          return skipHookApproval('inspection-failed')
        }
        if (result.status === 'error') {
          return skipHookApproval('inspection-failed')
        }
        const yamlHooks = (result.hooks as OrcaHooks | null) ?? null
        scriptContent =
          scriptKind === 'setup'
            ? getSetupTrustContent(yamlHooks)
            : scriptKind === 'vmRecipe'
              ? getVmRecipeTrustContent(yamlHooks)
              : (yamlHooks?.scripts?.[scriptKind] ?? '').trim()
      }
    } catch {
      return skipHookApproval('inspection-failed')
    }

    return confirmScriptContent(
      state,
      repoId,
      scriptKind,
      scriptContent,
      inspectedHostId,
      isCancelled,
      signal,
      review,
      context,
      inspectedHostId,
      paired.trust,
      paired.pairing
    )
  })
}
