import {
  buildTerminalAgentStartHookTelemetry,
  noteFirstTerminalAgentStart,
  type TerminalAgentStartHookContext
} from '../../../telemetry/agent-hook-telemetry'
import { isTelemetryEnabled, track } from '../../../telemetry/client'
import { getCohortAtEmit } from '../../../telemetry/cohort-classifier'
import { validate } from '../../../telemetry/validator'
import {
  agentKindSchema,
  launchSourceSchema,
  requestKindSchema
} from '#shared/telemetry/schemas/telemetry-property-schemas'
import type { PtySpawnIpcArgs } from '../spawn/spawn-types'

export function recordAgentStartTelemetry(
  telemetry: NonNullable<PtySpawnIpcArgs['telemetry']>,
  backend: 'pty' | 'structured' = 'pty',
  hookContext?: TerminalAgentStartHookContext
): boolean {
  const agentKind = agentKindSchema.safeParse(telemetry.agent_kind)
  const launchSource = launchSourceSchema.safeParse(telemetry.launch_source)
  const requestKind = requestKindSchema.safeParse(telemetry.request_kind)
  if (agentKind.success && launchSource.success && requestKind.success) {
    let hookTelemetry: ReturnType<typeof buildTerminalAgentStartHookTelemetry>
    try {
      hookTelemetry =
        hookContext && buildTerminalAgentStartHookTelemetry(hookContext, agentKind.data)
    } catch {
      // Enrichment errors must still send the plain launch event.
    }
    try {
      const payload = {
        semantics_version: 2 as const,
        backend,
        agent_kind: agentKind.data,
        launch_source: launchSource.data,
        request_kind: requestKind.data,
        ...hookTelemetry?.props,
        ...getCohortAtEmit()
      }
      const tracked = track('agent_started', payload)
      if (
        hookTelemetry?.firstStart &&
        (tracked || (isTelemetryEnabled() && validate('agent_started', payload).ok))
      ) {
        noteFirstTerminalAgentStart(
          hookTelemetry.firstStart.paneKey,
          hookTelemetry.firstStart.agent
        )
      }
      return tracked
    } catch {
      // Telemetry must not turn a proved process start into a launch failure.
    }
  }
  return false
}
