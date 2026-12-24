import { track } from '../../../telemetry/client'
import { getCohortAtEmit } from '../../../telemetry/cohort-classifier'
import type {
  AgentHookProfile,
  AgentHookSetup,
  AgentHookStartHost,
  AgentHookState
} from '../../../../shared/telemetry/schemas/telemetry-agent-hook-event-schemas'
import {
  agentKindSchema,
  launchSourceSchema,
  requestKindSchema
} from '../../../../shared/telemetry/schemas/telemetry-property-schemas'
import type { PtySpawnIpcArgs } from '../ipc/spawn-types'

export type TerminalAgentStartHookTelemetry = {
  hook_profile?: AgentHookProfile
  hooks?: AgentHookState
  hook_setup?: AgentHookSetup
  host?: AgentHookStartHost
}

export function recordAgentStartTelemetry(
  telemetry: NonNullable<PtySpawnIpcArgs['telemetry']>,
  backend: 'pty' | 'structured' = 'pty',
  hookTelemetry?: TerminalAgentStartHookTelemetry
): boolean {
  const agentKind = agentKindSchema.safeParse(telemetry.agent_kind)
  const launchSource = launchSourceSchema.safeParse(telemetry.launch_source)
  const requestKind = requestKindSchema.safeParse(telemetry.request_kind)
  if (agentKind.success && launchSource.success && requestKind.success) {
    try {
      return track('agent_started', {
        semantics_version: 2,
        backend,
        agent_kind: agentKind.data,
        launch_source: launchSource.data,
        request_kind: requestKind.data,
        ...hookTelemetry,
        ...getCohortAtEmit()
      })
    } catch {
      // Telemetry must not turn a proved process start into a launch failure.
    }
  }
  return false
}
