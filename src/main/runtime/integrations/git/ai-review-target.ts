import type { AiReviewTarget } from '../../../ai-review/ai-review-host'
import type { CommitMessageAgentEnvironmentResolvers } from '../../../text-generation/execution/commit-message-agent-environment'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import {
  localGitOptionsForTarget,
  requireLocalRuntimeGitRoute,
  type RuntimeGitTarget
} from './runtime-git-command-target'
import { localAgentRuntimeTargetForTarget } from './runtime-git-generation-context'

/** The worktree a Review with AI run uses, on this host; SSH hosts this process does not serve throw. */
export function aiReviewTargetFor(
  target: RuntimeGitTarget,
  store: RuntimeStore,
  agentEnvironment: CommitMessageAgentEnvironmentResolvers | undefined
): AiReviewTarget {
  requireLocalRuntimeGitRoute(target)
  const settings = store.getSettings()
  const instanceId = store.getWorktreeMeta(target.worktree.id)?.instanceId
  return {
    worktreeId: target.worktree.id,
    selector: `id:${target.worktree.id}`,
    ...(instanceId ? { instanceId } : {}),
    cwd: target.worktree.path,
    gitOptions: localGitOptionsForTarget(target),
    agentEnvironment,
    agentRuntimeTarget: localAgentRuntimeTargetForTarget(target),
    agentCmdOverrides: settings.agentCmdOverrides,
    hostSettings: settings.aiReview
  }
}
