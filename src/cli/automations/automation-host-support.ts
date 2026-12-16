import {
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY,
  AUTOMATION_SURFACE_RUNTIME_CAPABILITY
} from '../../shared/automations/automation-runtime-capabilities'
import {
  EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED,
  hasExtraAgentArgs
} from '../../shared/agent-launch/startup/automation-extra-agent-args'
import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import type { AutomationLaunchSetupFlags } from './automation-launch-setup-flags'
import { assertAutomationChatAgent } from './automation-chat-support'

const SETUP_CHOICE_HOST_UPDATE_REQUIRED =
  "This host's Orca is too old for --setup on automations. Update Orca on that host, or run the command without --setup."
const SURFACE_HOST_UPDATE_REQUIRED =
  "This host's Orca is too old for --surface on automations. Update Orca on that host, or run the command without --surface."

// Older runtimes silently strip these fields and would run without the requested arguments, setup choice or surface.
export async function assertAutomationFieldsSupported(
  client: RuntimeClient,
  fields: AutomationLaunchSetupFlags & { setupDecision?: 'run' | 'skip'; agentId?: TuiAgent },
  savedAgent?: TuiAgent
): Promise<void> {
  const patch = fields.launchSetupPatch
  const extraAgentArgs =
    patch?.arguments?.kind === 'legacy-extras' ? patch.arguments.value : fields.extraAgentArgs
  const needsExtraAgentArgs = hasExtraAgentArgs(extraAgentArgs)
  const needsSurface = patch?.surface !== undefined
  if (!needsExtraAgentArgs && !needsSurface && fields.setupDecision === undefined) {
    return
  }
  const capabilities = (await client.call<RuntimeStatus>('status.get')).result.capabilities ?? []
  if (
    needsExtraAgentArgs &&
    !capabilities.includes(AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError('incompatible_runtime', EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED)
  }
  if (needsSurface && !capabilities.includes(AUTOMATION_SURFACE_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', SURFACE_HOST_UPDATE_REQUIRED)
  }
  const agent = fields.agentId ?? savedAgent
  if (patch?.surface === 'chat' && agent) {
    await assertAutomationChatAgent(client, capabilities, agent)
  }
  if (
    fields.setupDecision !== undefined &&
    !capabilities.includes(AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError('incompatible_runtime', SETUP_CHOICE_HOST_UPDATE_REQUIRED)
  }
}
