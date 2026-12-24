import {
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY,
  AUTOMATION_START_DIR_RUNTIME_CAPABILITY
} from '../../shared/automations/automation-runtime-capabilities'
import {
  EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED,
  hasExtraAgentArgs
} from '../../shared/agent-launch/startup/automation-extra-agent-args'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const SETUP_CHOICE_HOST_UPDATE_REQUIRED =
  "This host's Orca is too old for --setup on automations. Update Orca on that host, or run the command without --setup."

export async function readAutomationHostCapabilities(client: RuntimeClient) {
  return (await client.call<RuntimeStatus>('status.get')).result.capabilities ?? []
}

// Older runtimes silently strip these fields and would run without the requested arguments or setup choice.
export async function assertAutomationFieldsSupported(
  client: RuntimeClient,
  fields: { extraAgentArgs?: string; setupDecision?: 'run' | 'skip'; startDir?: string | null }
) {
  const needsExtraAgentArgs = hasExtraAgentArgs(fields.extraAgentArgs)
  if (!needsExtraAgentArgs && fields.setupDecision === undefined && fields.startDir === undefined) {
    return
  }
  const capabilities = await readAutomationHostCapabilities(client)
  if (
    needsExtraAgentArgs &&
    !capabilities.includes(AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError('incompatible_runtime', EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED)
  }
  if (
    fields.setupDecision !== undefined &&
    !capabilities.includes(AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError('incompatible_runtime', SETUP_CHOICE_HOST_UPDATE_REQUIRED)
  }
  if (
    fields.startDir !== undefined &&
    !capabilities.includes(AUTOMATION_START_DIR_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      "This host's Orca is too old for --start-dir on automations. Update Orca on that host."
    )
  }
  return capabilities
}
