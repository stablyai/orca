import type { CommitMessageGenerationTarget } from '../../text-generation/source-control-text-generation-types'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../../text-generation/execution/commit-message-agent-environment'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'
import { blockedWslDistroForExec } from '../../wsl/discovery/wsl-background-exec-gate'

export type GenerationTargetPreparation =
  | { kind: 'ready'; target: CommitMessageGenerationTarget }
  /** Background naming must not boot a distro stopped since the hook fired (E9). */
  | { kind: 'wsl-stopped'; distro: string }
  | { kind: 'env-failed' }

export async function prepareGenerationTarget(
  worktreePath: string,
  agentId: string,
  deps: { getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined }
): Promise<GenerationTargetPreparation> {
  // A WSL worktree runs the agent in its distro with that distro's account, like commit messages.
  const wslDistro = wslDistroForCommand(worktreePath)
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
      cwd: worktreePath,
      ...(wslDistro ? { wslDistro } : {}),
      ...(localEnv.env ? { env: localEnv.env } : {})
    }
  }
}

export async function resolveGenerationTarget(
  worktreePath: string,
  agentId: string,
  deps: { getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined }
): Promise<CommitMessageGenerationTarget | null> {
  const prepared = await prepareGenerationTarget(worktreePath, agentId, deps)
  return prepared.kind === 'ready' ? prepared.target : null
}
