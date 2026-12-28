import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentToAgentKind } from '#shared/agent-status/identity/agent-kind'
import { utcDayIndex } from '#shared/telemetry/telemetry-day'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'
import { isTelemetryEnabled, telemetrySettings, track } from './client'
import { registerEventSamplingSessionReset } from './event-sampling'

type LateModelOutcome = EventProps<'native_chat_late_model_outcome'>['result']
let claimedDay: number | undefined
registerEventSamplingSessionReset(() => {
  claimedDay = undefined
})

/** Records the first OpenCode late-model wait outcome each UTC day for a fixed eighth of installs. */
export function recordLateModelOutcome(agent: string, result: LateModelOutcome): void {
  try {
    const settings = telemetrySettings()
    if (!/^[01]/.test(settings?.installId ?? '') || !isTelemetryEnabled()) {
      return
    }
    const day = utcDayIndex(Date.now())
    claimedDay ??= settings?.chatMessageSentDays?.lateModel ?? -1
    if (day === claimedDay) {
      return
    }
    const agent_kind = isTuiAgent(agent) ? tuiAgentToAgentKind(agent) : 'other'
    if (track('native_chat_late_model_outcome', { agent_kind, result, sample_rate: 0.125 })) {
      claimedDay = day
    }
  } catch {
    // Telemetry must never break or delay a chat send.
  }
}
