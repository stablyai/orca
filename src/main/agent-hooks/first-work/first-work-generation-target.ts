import type { CommitMessageGenerationTarget } from '../../text-generation/source-control-text-generation-types'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../../text-generation/execution/commit-message-agent-environment'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'

export type GenerationTargetDeps = {
  getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
  /** The project runtime's distro for this workspace, null for the host; see firstWorkGenerationWslDistro. */
  getGenerationWslDistro: (worktreeId: string) => string | null
}

export type GenerationTargetPreparation =
  | { kind: 'ready'; target: CommitMessageGenerationTarget }
  /** Background naming must not boot a distro stopped since the hook fired (E9). */
  | { kind: 'wsl-stopped'; distro: string }
  | { kind: 'env-failed' }

export async function prepareGenerationTarget(
  workspace: { worktreeId: string; cwd: string },
  agentId: string,
  deps: GenerationTargetDeps
): Promise<GenerationTargetPreparation> {
  // Route by the project runtime, as commit-message generation does: a WSL runtime runs the agent
  // in its distro with that distro's account, a Windows runtime on the host with the host's.
  const wslDistro = deps.getGenerationWslDistro(workspace.worktreeId)
  if (wslDistro) {
    const blocked = await blockedWslDistroForExec(wslDistro)
    if (blocked) {
      return { kind: 'wsl-stopped', distro: blocked.distro }
    }
  }
  const localEnv = await prepareLocalCommitMessageAgentEnv(
    agentId,
    deps.getAgentEnvResolvers(),
    wslDistro ? { runtime: 'wsl', wslDistro } : { runtime: 'host' }
  )
  if (!localEnv.ok) {
    return { kind: 'env-failed' }
  }
  return {
    kind: 'ready',
    target: {
      kind: 'local',
      cwd: workspace.cwd,
      ...(wslDistro ? { wslDistro } : {}),
      ...(localEnv.env ? { env: localEnv.env } : {})
    }
  }
}

export async function resolveGenerationTarget(
  workspace: { worktreeId: string; cwd: string },
  agentId: string,
  deps: GenerationTargetDeps
): Promise<CommitMessageGenerationTarget | null> {
  const prepared = await prepareGenerationTarget(workspace, agentId, deps)
  return prepared.kind === 'ready' ? prepared.target : null
}
