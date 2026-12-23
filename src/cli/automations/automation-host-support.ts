import {
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY,
  AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY,
  AUTOMATION_SHOW_RUN_CHAT_UPDATE_REQUIRED_MESSAGE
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

// Older runtimes silently strip these fields and would run without what was asked.
export async function assertAutomationFieldsSupported(
  client: RuntimeClient,
  fields: { extraAgentArgs?: string; setupDecision?: 'run' | 'skip'; showRunChat?: boolean }
) {
  const needsExtraAgentArgs = hasExtraAgentArgs(fields.extraAgentArgs)
  if (!needsExtraAgentArgs && fields.setupDecision === undefined && !fields.showRunChat) {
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
  if (fields.showRunChat && !capabilities.includes(AUTOMATION_SHOW_RUN_CHAT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      AUTOMATION_SHOW_RUN_CHAT_UPDATE_REQUIRED_MESSAGE
    )
  }
  return capabilities
}
