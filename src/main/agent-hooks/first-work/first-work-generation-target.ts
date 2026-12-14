import type { CommitMessageGenerationTarget } from '../../text-generation/source-control-text-generation-types'
import {
  prepareLocalCommitMessageAgentEnv,
  type CommitMessageAgentEnvironmentResolvers
} from '../../text-generation/execution/commit-message-agent-environment'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import type { FirstWorkGenerationRuntime } from './first-work-generation-runtime'

export type GenerationTargetDeps = {
  getAgentEnvResolvers: () => CommitMessageAgentEnvironmentResolvers | undefined
  /** The workspace's project runtime; see firstWorkGenerationRuntime. */
  getGenerationRuntime: (worktreeId: string) => FirstWorkGenerationRuntime
}

export type GenerationTargetPreparation =
  | { kind: 'ready'; target: CommitMessageGenerationTarget }
  /** Background naming must not boot a distro stopped since the hook fired (E9). */
  | { kind: 'wsl-stopped'; distro: string }
  | { kind: 'env-failed' }
  | { kind: 'runtime-repair'; error: string }

/**
 * The distro that is stopped, if any, among the runtime's and a WSL-share cwd's. Background naming
 * asks before its first Git read too, since any `wsl.exe` or 9P touch boots it (E9); the Try again
 * user act passes. A runtime needing repair is reported by prepareGenerationTarget instead.
 */
export async function stoppedGenerationDistro(
  workspace: { worktreeId: string; cwd: string },
  deps: Pick<GenerationTargetDeps, 'getGenerationRuntime'>
): Promise<string | null> {
  const runtime = deps.getGenerationRuntime(workspace.worktreeId)
  const blocked = await blockedWslDistroForPath(
    workspace.cwd,
    runtime.kind === 'wsl' ? runtime.distro : null
  )
  return blocked?.distro ?? null
}

export async function prepareGenerationTarget(
  workspace: { worktreeId: string; cwd: string },
  agentId: string,
  deps: GenerationTargetDeps
): Promise<GenerationTargetPreparation> {
  // A WSL runtime runs the agent in its distro with that distro's account; a Windows runtime on
  // the host with the host's, even for a WSL-share path.
  const runtime = deps.getGenerationRuntime(workspace.worktreeId)
  if (runtime.kind === 'repair-required') {
    return { kind: 'runtime-repair', error: runtime.error }
  }
  const wslDistro = runtime.kind === 'wsl' ? runtime.distro : null
  // Covers the runtime's distro and a WSL-share cwd the host agent would open over 9P.
  const blocked = await blockedWslDistroForPath(workspace.cwd, wslDistro)
  if (blocked) {
    return { kind: 'wsl-stopped', distro: blocked.distro }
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
