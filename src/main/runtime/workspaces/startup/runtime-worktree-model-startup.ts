import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { prepareExecutionHostStartupInputs } from '../../../opencode/model-launch/opencode-model-startup-plan'
import type { AgentStartupPlanInputs } from '../../../../shared/agent-launch/startup/agent-startup-plan-inputs'
import type { AgentLaunchRuntime } from '../../../../shared/agent-launch/startup/agent-launch-runtime'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { isWslTerminalSpawn } from '../../../pty/host-env/wsl-terminal-spawn'
import { resolveWslHostAgentLaunchInputsAsync } from '../../terminal/launch/wsl-host-agent-terminal-launch'
import { WorktreeModelStartupRefusal } from './worktree-model-startup-refusal'

import type { PlanVibeCatalogCheck } from '../../terminal/launch/mistral-vibe/vibe-terminal-model'

export type WorktreeModelStartupEnvironment = {
  planVibeCatalogCheck?: PlanVibeCatalogCheck
  repo: Pick<Repo, 'path' | 'connectionId' | 'executionHostId'>
  launchScope?: { path: string; connectionId: string | null }
  accountEnv?: Readonly<Record<string, string>>
  startupCwd?: string
  signal?: AbortSignal
}

export async function prepareWorktreeModelStartupInputs(
  requested: AgentStartupPlanInputs,
  launchRuntime: AgentLaunchRuntime | Error,
  environment: WorktreeModelStartupEnvironment
): ReturnType<typeof prepareExecutionHostStartupInputs> {
  const { repo, launchScope, accountEnv, startupCwd, signal } = environment
  const base = launchScope?.path ?? repo.path
  const isRemote = launchScope
    ? Boolean(launchScope.connectionId)
    : getRepoExecutionHostId(repo) !== LOCAL_EXECUTION_HOST_ID
  const inputs = await resolveWslHostAgentLaunchInputsAsync(
    requested.agent === 'mistral-vibe' ? { ...requested, isRemote } : requested
  )
  const cwd =
    inputs.agent === 'mistral-vibe'
      ? (resolveTerminalStartupCwd(base, startupCwd) ?? base)
      : repo.path
  try {
    return await prepareExecutionHostStartupInputs({
      inputs,
      planVibeCatalogCheck: environment.planVibeCatalogCheck,
      accountEnv,
      signal,
      cwd,
      isWsl: isWslTerminalSpawn(
        launchRuntime instanceof Error ? undefined : launchRuntime.pty.shellOverride,
        cwd
      )
    })
  } catch (error) {
    if (inputs.agent === 'mistral-vibe' && !signal?.aborted && error instanceof Error) {
      throw new WorktreeModelStartupRefusal(
        error instanceof OrchestrationError ? error.code : 'agent_unconfigured',
        error.message,
        error instanceof OrchestrationError ? error.data : undefined
      )
    }
    // Compilation precedes creation: retain the legacy recipe here without repeating the plugin hook or RPC.
    if (
      inputs.agent === 'opencode' &&
      !signal?.aborted &&
      error instanceof OrchestrationError &&
      error.code === 'capability_unsupported' &&
      [
        OPENCODE_MODEL_TRANSPORT_REFUSAL,
        OPENCODE_MODEL_CONFIG_REFUSAL,
        OPENCODE_MODEL_NOT_FOUND_REFUSAL,
        OPENCODE_MODEL_VERSION_REFUSAL,
        OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
      ].includes(error.message)
    ) {
      return { inputs }
    }
    throw error
  }
}
