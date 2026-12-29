import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  resolveWslHostAgentLaunchInputsAsync,
  WslHostWindowsOnlyAgentError
} from '../../terminal/launch/wsl-host-agent-terminal-launch'
import { readInstalledManagedAgents } from '../../../preflight/managed-agent-detection'
import { isWslHostOrcadProcessAsync } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import {
  AGENT_COPY_DISABLED_MESSAGE,
  agentCopyIdFromLaunchOptions,
  findAgentCopy,
  applyAgentCopyFromOptions
} from '#shared/agent-launch/catalog/agent-copies'
import { repoIsRemote } from '#shared/agent-launch/startup/agent-launch-remote'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { Repo } from '#shared/repository/repo-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { RuntimeManagedWorktreeCreateArgs } from './runtime-managed-worktree-create-types'

/** Only the agent check before workspace creation may raise this effect-free refusal. */
export class WorktreeCreateAgentRefusedError extends OrchestrationError {}

export function refuseDisabledWorktreeCopy(
  args: RuntimeManagedWorktreeCreateArgs,
  settings: Pick<GlobalSettings, 'agentCopies'>
): void {
  const id = agentCopyIdFromLaunchOptions(args.startupSessionOptions, args.startupLaunchPreferences)
  if (id && findAgentCopy(settings, id)?.disabled) {
    throw new WorktreeCreateAgentRefusedError('agent_unconfigured', AGENT_COPY_DISABLED_MESSAGE, {
      effectsApplied: false
    })
  }
}

/** Coded, so the CLI prints the reason instead of an unconfirmed launch. */
function rethrowWorktreeCreateAgentRefusal(error: unknown): never {
  throw error instanceof WslHostWindowsOnlyAgentError
    ? new WorktreeCreateAgentRefusedError('agent_unconfigured', error.message, {
        effectsApplied: false
      })
    : error
}

/** `planned`, refusing before the create when the workspace's agent is installed only on Windows. */
export async function refuseWindowsOnlyCreateAgent<
  T extends { effectiveStartup?: unknown; effectiveCreatedWithAgent?: TuiAgent }
>(
  planned: Promise<T>,
  args: RuntimeManagedWorktreeCreateArgs,
  repo: Repo,
  settings: Partial<Pick<GlobalSettings, 'agentCopies' | 'agentCmdOverrides' | 'disabledTuiAgents'>>
): Promise<T> {
  const startup = await planned.catch(rethrowWorktreeCreateAgentRefusal)
  // An agent disabled on this host is absent here: nothing starts it.
  const later = args.agentStartedLater
  const agent =
    startup.effectiveCreatedWithAgent ??
    (later && isTuiAgentEnabled(later, settings.disabledTuiAgents) ? later : undefined)
  if (
    !startup.effectiveStartup &&
    agent &&
    !args.promisedAgentChat &&
    !repoIsRemote(repo) &&
    (await isWslHostOrcadProcessAsync())
  ) {
    const launchSettings = applyAgentCopyFromOptions(
      agent,
      settings,
      args.startupSessionOptions ?? args.startupLaunchPreferences
    )
    await refuseAgentStartedLater(agent, launchSettings.agentCmdOverrides)
  }
  return startup
}

/** The New Workspace window names its agent but starts it after the create, once Chat or CLI is settled. */
async function refuseAgentStartedLater(
  agent: TuiAgent,
  cmdOverrides: Partial<Record<TuiAgent, string>> = {}
): Promise<void> {
  try {
    await resolveWslHostAgentLaunchInputsAsync({
      agent,
      cmdOverrides,
      platform: process.platform
    })
  } catch (error) {
    // A chat can still run Orca's own copy.
    if (!(await readInstalledManagedAgents()).some((installed) => installed === agent)) {
      rethrowWorktreeCreateAgentRefusal(error)
    }
  }
}
