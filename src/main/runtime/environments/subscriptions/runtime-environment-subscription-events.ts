import { recordRemoteStructuredChatTelemetry } from '../../../telemetry/structured-chat-dispatch'
import { decodeSessionTabsDeltaEvents } from './runtime-environment-session-tabs-delta-decoding'
import { LEGACY_JOURNAL_RETIREMENT_AVAILABLE } from '../../../../shared/remote-runtime/protocol/legacy-journal-retirement-relay'

export function decodeRuntimeEnvironmentSubscriptionEvents(
  method: string,
  onEvent: Parameters<typeof decodeSessionTabsDeltaEvents>[1],
  isCurrent: () => boolean,
  onLegacyJournalRetirementAvailable?: (runtimeId: string) => void
): typeof onEvent {
  return decodeSessionTabsDeltaEvents(method, (payload) => {
    if (
      method === 'runtime.clientEvents.subscribe' &&
      isCurrent() &&
      payload.type === 'response' &&
      payload.response.ok
    ) {
      const event = payload.response.result
      if (
        typeof event === 'object' &&
        event !== null &&
        'type' in event &&
        event.type === LEGACY_JOURNAL_RETIREMENT_AVAILABLE
      ) {
        onLegacyJournalRetirementAvailable?.(payload.response._meta.runtimeId)
        return
      }
      if (
        typeof event === 'object' &&
        event !== null &&
        'type' in event &&
        (event.type === 'structuredChatMessageDispatch' ||
          event.type === 'structuredChatPromptAccepted' ||
          event.type === 'structuredChatAgentStart') &&
        recordRemoteStructuredChatTelemetry(event)
      ) {
        return
      }
    }
    onEvent(payload)
  })
}
