import {
  EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED,
  hasExtraAgentArgs
} from '../../shared/agent-launch/startup/automation-extra-agent-args'
import type { Automation } from '../../shared/automations/automation-definition'
import { AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY } from '../../shared/automations/automation-runtime-capabilities'
import { automationCanonicalLaunchSetup } from '../../shared/automations/launch/automation-canonical-launch-setup'
import { hasModernAutomationLaunchSetup } from '../../shared/automations/launch/automation-launch-setup'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeClientError } from '../runtime/connection/types'
import type { RuntimeClient } from '../runtime/client'

/** An explicit empty value clears saved extras. */
export function getExtraAgentArgsFlag(flags: Map<string, string | boolean>): string | undefined {
  if (!flags.has('extra-agent-args')) {
    return undefined
  }
  const value = flags.get('extra-agent-args')
  if (typeof value !== 'string') {
    throw new RuntimeClientError(
      'invalid_argument',
      '--extra-agent-args requires a value; use --extra-agent-args="--model opus --effort high", or --extra-agent-args= to clear'
    )
  }
  return value
}

export function assertArgsEditable(
  automation: Automation,
  extraAgentArgs: string | undefined
): void {
  if (!hasExtraAgentArgs(extraAgentArgs)) {
    return
  }
  const setup = automationCanonicalLaunchSetup(automation)
  if (setup.surface === 'chat' && !hasModernAutomationLaunchSetup(setup)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This automation runs as Chat, where --extra-agent-args has no effect. Use `orca automations create --extra-agent-args ...` to create a Terminal automation.'
    )
  }
}

// Older runtimes silently strip extraAgentArgs and would run without the requested arguments.
export async function assertExtraAgentArgsSupported(
  client: RuntimeClient,
  extraAgentArgs: string | undefined
): Promise<void> {
  if (!hasExtraAgentArgs(extraAgentArgs)) {
    return
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', EXTRA_AGENT_ARGS_HOST_UPDATE_REQUIRED)
  }
}
