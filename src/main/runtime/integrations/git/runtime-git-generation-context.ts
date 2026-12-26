import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import type { getPullRequestDraftContext } from '../../../text-generation/pull-request-context/pull-request-context'
import { mergeLegacyCommitMessageAiIntoSourceControlAi } from '../../../../shared/source-control/ai/settings/source-control-ai-legacy-reconciliation'
import type {
  SourceControlAiSettingsInput,
  ResolvedSourceControlAiGenerationParams
} from '../../../../shared/source-control/ai/source-control-ai-operation-resolution'
import type { SourceControlAiOperation } from '../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import type { CommitMessageAgentRuntimeTarget } from '../../../text-generation/execution/commit-message-agent-environment'
import type { CommitMessageGenerationTarget } from '../../../text-generation/source-control-text-generation-types'
import type { HostedReviewProvider } from '#shared/source-control/hosted-review/hosted-review-contracts'
import type { PullRequestLinkedIssueMeta } from '../../../source-control/linked-issue-provider'
import type { LinkedIssueRequest } from '../../../source-control/pull-request-linked-issue'
import {
  localGitOptionsForTarget,
  type RuntimeGitCommandHost,
  type RuntimeGitTarget
} from './runtime-git-command-target'

type PullRequestDraftGitExec = Parameters<typeof getPullRequestDraftContext>[0]

/** Runs the PR draft-context probes on a local target. */
export function pullRequestDraftGitExec(target: RuntimeGitTarget): PullRequestDraftGitExec {
  return (argv, options) =>
    gitExecFileAsync(argv, {
      cwd: target.worktree.path,
      ...localGitOptionsForTarget(target),
      ...(options?.maxBuffer === undefined ? {} : { maxBuffer: options.maxBuffer }),
      ...(options?.timeoutMs === undefined && options?.timeout === undefined
        ? {}
        : { timeout: options?.timeoutMs ?? options?.timeout }),
      admissionTier: 'interactive'
    })
}

export type RuntimeCommitMessageSettingsOverride = Partial<
  Pick<
    GlobalSettings,
    'commitMessageAi' | 'sourceControlAi' | 'agentCmdOverrides' | 'defaultTuiAgent'
  >
> & {
  commitMessageDiscoveryHostKey?: string
  sourceControlAiResolvedParams?: ResolvedSourceControlAiGenerationParams
}

export function getRuntimeGitGenerationSettings(
  settings: SourceControlAiSettingsInput,
  settingsOverride: RuntimeCommitMessageSettingsOverride | undefined,
  operation: SourceControlAiOperation
): SourceControlAiSettingsInput {
  const mergedSettings = { ...settings, ...settingsOverride }
  if (
    settingsOverride?.commitMessageAi !== undefined &&
    settingsOverride.sourceControlAi === undefined
  ) {
    mergedSettings.sourceControlAi = mergeLegacyCommitMessageAiIntoSourceControlAi(
      settings.sourceControlAi,
      settingsOverride.commitMessageAi,
      { pullRequestInstructionsFromLegacy: operation === 'pullRequest' }
    )
  }
  return mergedSettings
}

/** Discovery accepts folder workspaces that lack a repo row, so also detect Windows WSL UNC paths. */
export function localWslDistroForModelDiscovery(target: RuntimeGitTarget): string | undefined {
  if (target.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return undefined
  }
  return (
    localGitOptionsForTarget(target).wslDistro ??
    (process.platform === 'win32' ? parseWslUncPath(target.worktree.path)?.distro : undefined)
  )
}

export function localAgentRuntimeTargetForTarget(
  target: RuntimeGitTarget
): CommitMessageAgentRuntimeTarget {
  const wslDistro = localGitOptionsForTarget(target).wslDistro
  return wslDistro ? { runtime: 'wsl', wslDistro } : { runtime: 'host' }
}

export function localTextGenerationTargetForTarget(
  target: RuntimeGitTarget,
  env?: NodeJS.ProcessEnv
): Extract<CommitMessageGenerationTarget, { kind: 'local' }> {
  const wslDistro = localGitOptionsForTarget(target).wslDistro
  return {
    kind: 'local',
    cwd: target.worktree.path,
    ...(wslDistro ? { wslDistro } : {}),
    ...(env ? { env } : {})
  }
}

export function linkedIssueRequestForTarget(
  host: RuntimeGitCommandHost,
  target: RuntimeGitTarget,
  provider?: HostedReviewProvider
): LinkedIssueRequest {
  return {
    meta: linkedIssueMetaForTarget(host, target),
    provider,
    repoPath: target.worktree.path,
    localGitOptions: { ...localGitOptionsForTarget(target), admissionTier: 'interactive' }
  }
}

function linkedIssueMetaForTarget(
  host: RuntimeGitCommandHost,
  target: RuntimeGitTarget
): PullRequestLinkedIssueMeta | null {
  const live = host.getWorktreeLinkedIssueMeta?.(target.worktree.id)
  if (live !== undefined) {
    return live
  }
  const liveGitHubIssue = host.getWorktreeLinkedIssue?.(target.worktree.id)
  return {
    linkedIssue: liveGitHubIssue === undefined ? target.worktree.linkedIssue : liveGitHubIssue,
    linkedGitLabIssue: target.worktree.linkedGitLabIssue,
    linkedWorkItem: target.worktree.linkedWorkItem,
    linkedItems: target.worktree.linkedItems
  }
}
