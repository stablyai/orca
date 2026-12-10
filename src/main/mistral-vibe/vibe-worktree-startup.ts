import { MANAGED_DATA_ACCOUNT_RESUME_ENV } from '../../shared/agent-launch/environment/managed-data-account-resume'

export const VIBE_WORKTREE_MODEL_ENV = 'ORCA_VIBE_STARTUP_MODEL'
const EFFORT = 'ORCA_VIBE_STARTUP_EFFORT'

export function vibeWorktreeStartupEnv(selection: {
  accountId: string
  model?: string
  effort?: string
}) {
  return {
    [MANAGED_DATA_ACCOUNT_RESUME_ENV]: selection.accountId,
    [VIBE_WORKTREE_MODEL_ENV]: selection.model ?? '',
    [EFFORT]: selection.effort ?? ''
  }
}

export class VibeTerminalStartupRefusal extends Error {}

/** A window may hold the recipe until activation. Consume it only at a fresh spawn's actual cwd. */
export async function verifyVibeWorktreeSpawn(
  env: Record<string, string>,
  cwd: string | undefined,
  isRemote: boolean,
  isWsl: boolean
): Promise<Record<string, string>> {
  const { [VIBE_WORKTREE_MODEL_ENV]: model, [EFFORT]: effort, ...agentEnv } = env
  try {
    if (!cwd || !agentEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV]) {
      throw new Error('Mistral Vibe startup needs its verified account and working directory.')
    }
    const { prepareVibeTerminalModel } = await import('./vibe-terminal-model')
    await prepareVibeTerminalModel({
      inputs: {
        platform: process.platform,
        isRemote,
        agentEnv,
        sessionOptions: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
      },
      cwd,
      isWsl
    })
  } catch (error) {
    throw new VibeTerminalStartupRefusal(error instanceof Error ? error.message : String(error))
  }
  return agentEnv
}
