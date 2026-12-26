import { OrchestrationError } from '../../orchestration/orchestration-error'
import {
  OPENCODE_MODEL_TRANSPORT_REFUSAL,
  OPENCODE_MODEL_CONFIG_REFUSAL,
  OPENCODE_MODEL_NOT_FOUND_REFUSAL,
  OPENCODE_MODEL_VERSION_REFUSAL,
  OPENCODE_MODEL_VERSION_UNREADABLE_REFUSAL
} from '../../../../shared/agent-launch/choices/agent-launch-model-preferences'
import { prepareOpenCodeModelStartupInputs } from '../../../opencode/model-launch/opencode-model-startup-plan'
import { resolveWslHostAgentLaunchInputsAsync } from '../../terminal/launch/wsl-host-agent-terminal-launch'

export async function prepareWorktreeModelStartupInputs(
  requested: Parameters<typeof prepareOpenCodeModelStartupInputs>[0]
): ReturnType<typeof prepareOpenCodeModelStartupInputs> {
  // On a WSL host, the agent a new workspace starts with gets the same distro-path rule and
  // Windows-only refusal as a new agent tab.
  const options = {
    ...requested,
    inputs: await resolveWslHostAgentLaunchInputsAsync(requested.inputs)
  }
  try {
    return await prepareOpenCodeModelStartupInputs(options)
  } catch (error) {
    // Compilation precedes creation: retain the legacy recipe here without repeating the plugin hook or RPC.
    if (
      !options.signal?.aborted &&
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
      return { inputs: options.inputs }
    }
    throw error
  }
}
