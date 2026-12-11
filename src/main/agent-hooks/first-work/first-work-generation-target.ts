import type { CommitMessageGenerationTarget } from '../../text-generation/source-control-text-generation-types'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../../text-generation/execution/commit-message-agent-environment'
import { wslDistroForCommand } from '../../../shared/file-access/wsl-paths'

export async function resolveGenerationTarget(
  worktreePath: string,
  agentId: string,
  deps: { getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined }
): Promise<CommitMessageGenerationTarget | null> {
  // A WSL worktree runs the agent in its distro with that distro's account, like commit messages.
  const wslDistro = wslDistroForCommand(worktreePath)
  const localEnv = await prepareLocalCommitMessageAgentEnv(
    agentId,
    deps.getAgentEnvResolvers(),
    wslDistro ? { runtime: 'wsl', wslDistro } : { runtime: 'host' }
  )
  if (!localEnv.ok) {
    return null
  }
  return {
    kind: 'local',
    cwd: worktreePath,
    ...(wslDistro ? { wslDistro } : {}),
    ...(localEnv.env ? { env: localEnv.env } : {})
  }
}
