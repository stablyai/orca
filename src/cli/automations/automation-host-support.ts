import type { AutomationPrecheck } from '#shared/automations/automation-definition'
import {
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_PRECHECK_ON_ERROR_HOST_UPDATE_REQUIRED,
  AUTOMATION_PRECHECK_ON_ERROR_RUNTIME_CAPABILITY,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import {
  EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED,
  hasExtraAgentArgs
} from '../../shared/agent-launch/startup/automation-extra-agent-args'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

const SETUP_CHOICE_HOST_UPDATE_REQUIRED =
  "This host's Orca is too old for --setup on automations. Update Orca on that host, or run the command without --setup."

export async function readAutomationHostCapabilities(client: RuntimeClient) {
  return (await client.call('status.get')).result.capabilities ?? []
}

// Older runtimes silently strip these fields and would run without the requested arguments, setup choice or precheck error policy.
export async function assertAutomationFieldsSupported(
  client: RuntimeClient,
  fields: {
    extraAgentArgs?: string
    setupDecision?: 'run' | 'skip'
    precheck?: AutomationPrecheck | null
  }
) {
  const needsExtraAgentArgs = hasExtraAgentArgs(fields.extraAgentArgs)
  const needsPrecheckOnError = fields.precheck?.onError === 'run'
  if (!needsExtraAgentArgs && fields.setupDecision === undefined && !needsPrecheckOnError) {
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
    needsPrecheckOnError &&
    !capabilities.includes(AUTOMATION_PRECHECK_ON_ERROR_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      AUTOMATION_PRECHECK_ON_ERROR_HOST_UPDATE_REQUIRED
    )
  }
  return capabilities
}
