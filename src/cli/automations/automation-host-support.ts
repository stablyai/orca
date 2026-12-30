import {
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY
} from '../../shared/automations/automation-runtime-capabilities'
import {
  EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED,
  hasExtraAgentArgs
} from '../../shared/agent-launch/startup/automation-extra-agent-args'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const SETUP_CHOICE_HOST_UPDATE_REQUIRED =
  "This host's Orca is too old for --setup on automations. Update Orca on that host, or run the command without --setup."
const KEEP_WORKERS_OPEN_HOST_UPDATE_REQUIRED =
  "This host's Orca is too old for --keep-workers-open/--no-keep-workers-open on automations. Update Orca on that host, or run the command without that flag."

export async function readAutomationHostCapabilities(client: RuntimeClient) {
  return (await client.call('status.get')).result.capabilities ?? []
}

// Older runtimes silently strip these fields and would run without the requested arguments, setup, or worker retention choice.
export async function assertAutomationFieldsSupported(
  client: RuntimeClient,
  fields: { extraAgentArgs?: string; setupDecision?: 'run' | 'skip'; keepWorkersOpen?: boolean }
) {
  const needsExtraAgentArgs = hasExtraAgentArgs(fields.extraAgentArgs)
  if (
    !needsExtraAgentArgs &&
    fields.setupDecision === undefined &&
    fields.keepWorkersOpen === undefined
  ) {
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
    fields.keepWorkersOpen !== undefined &&
    !capabilities.includes(AUTOMATION_KEEP_WORKERS_OPEN_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError('incompatible_runtime', KEEP_WORKERS_OPEN_HOST_UPDATE_REQUIRED)
  }
  return capabilities
}
