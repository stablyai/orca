import { VibeTerminalStartupRefusal } from '../../../../managed-data-accounts/vibe-terminal-startup-refusal'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { MANAGED_DATA_ACCOUNT_RESUME_ENV } from '../../../../../shared/agent-launch/environment/managed-data-account-resume'
import type { VibeTerminalCatalogSelection } from './vibe-terminal-model'

export const VIBE_WORKTREE_MODEL_ENV = 'ORCA_VIBE_STARTUP_MODEL'
const EFFORT = 'ORCA_VIBE_STARTUP_EFFORT'
const COMMAND = 'ORCA_VIBE_STARTUP_COMMAND'
const SHELL = 'ORCA_VIBE_STARTUP_COMMAND_SHELL'

export function vibeWorktreeStartupEnv(selection: VibeTerminalCatalogSelection) {
  return {
    [MANAGED_DATA_ACCOUNT_RESUME_ENV]: selection.accountId,
    [VIBE_WORKTREE_MODEL_ENV]: selection.model ?? '',
    [EFFORT]: selection.effort ?? '',
    [COMMAND]: selection.commandOverride ?? '',
    [SHELL]: selection.shell ?? ''
  }
}

/** A window may hold the recipe until activation. Consume it only at a fresh spawn's actual cwd. */
export async function verifyVibeWorktreeSpawn(
  env: Record<string, string>,
  cwd: string | undefined,
  isRemote: boolean,
  isWsl: boolean,
  signal?: AbortSignal
): Promise<Record<string, string>> {
  const {
    [VIBE_WORKTREE_MODEL_ENV]: model,
    [EFFORT]: effort,
    [COMMAND]: commandOverride,
    [SHELL]: shell,
    ...agentEnv
  } = env
  try {
    if (!cwd || !agentEnv[MANAGED_DATA_ACCOUNT_RESUME_ENV]) {
      throw new Error('Mistral Vibe startup needs its verified account and working directory.')
    }
    const { prepareVibeTerminalModel } = await import('./vibe-terminal-model')
    await prepareVibeTerminalModel({
      inputs: {
        platform: process.platform,
        isRemote,
        cmdOverrides: { 'mistral-vibe': commandOverride },
        agentArgs: null,
        shell: shell === 'posix' || shell === 'cmd' || shell === 'powershell' ? shell : undefined,
        agentEnv,
        sessionOptions: { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
      },
      cwd,
      isWsl,
      signal
    })
  } catch (error) {
    signal?.throwIfAborted()
    throw new VibeTerminalStartupRefusal(errorMessage(error))
  }
  return agentEnv
}
