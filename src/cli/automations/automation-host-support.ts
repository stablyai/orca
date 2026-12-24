import {
  AUTOMATION_EXTRA_AGENT_ARGS_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY,
  AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE,
  AUTOMATION_SETUP_CHOICE_RUNTIME_CAPABILITY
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

/**
 * Refuses fields the receiving host would silently strip, and returns the probed runtime id so
 * the caller can pin the mutation to that runtime with `preflightRuntimeId`.
 */
export async function assertAutomationFieldsSupported(
  client: RuntimeClient,
  fields: {
    extraAgentArgs?: string
    setupDecision?: 'run' | 'skip'
    skipScheduleSpread?: boolean
    /** Stored value being cleared by an explicit false: an older host would strand it. */
    currentSkipScheduleSpread?: boolean
  },
  writerStatus?: { result: RuntimeStatus; _meta: { runtimeId: string } }
): Promise<string | undefined> {
  const needsExtraAgentArgs = hasExtraAgentArgs(fields.extraAgentArgs)
  const needsScheduleSpreadOptOut =
    fields.skipScheduleSpread === true ||
    (fields.skipScheduleSpread === false && fields.currentSkipScheduleSpread === true)
  if (!needsExtraAgentArgs && fields.setupDecision === undefined && !needsScheduleSpreadOptOut) {
    return undefined
  }
  const status = writerStatus ?? (await client.call<RuntimeStatus>('status.get'))
  const capabilities = status.result.capabilities ?? []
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
    needsScheduleSpreadOptOut &&
    !capabilities.includes(AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      AUTOMATION_SCHEDULE_SPREAD_OPT_OUT_UPDATE_REQUIRED_MESSAGE
    )
  }
  return status._meta.runtimeId
}
