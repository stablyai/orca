import { statusHarnessOf } from '../../../../agent-status/contracts/agent-status-types'
import type { AgentHookEventPayload } from '../../../listener-event'

/** Claude reported only the model a person switched to, which says nothing of its turn. */
export function reportsOnlyClaudeModel(
  event: Pick<AgentHookEventPayload, 'hookEventName' | 'payload'>
): boolean {
  return event.hookEventName === 'PostModelSwitch' && statusHarnessOf(event.payload) === 'claude'
}

/** The row with the model its own conversation was switched to, and nothing else of the event. */
export function withReportedClaudeModel<Row extends AgentHookEventPayload>(
  previous: Row,
  { providerSession }: AgentHookEventPayload
): Row {
  const session = previous.providerSession
  return statusHarnessOf(previous.payload) !== 'claude' ||
    !session ||
    !providerSession?.model ||
    session.id !== providerSession.id ||
    session.model === providerSession.model
    ? previous
    : { ...previous, providerSession: { ...session, model: providerSession.model } }
}
