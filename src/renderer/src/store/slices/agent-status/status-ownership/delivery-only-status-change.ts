import { isAgentStatusFresh } from '#shared/agent-status/contracts/agent-status-freshness'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import { structuralValuesEqualIgnoringUndefined } from '#shared/collections/structural-value-equality'

function withoutDeliveryFields(entry: AgentStatusEntry) {
  const {
    updatedAt: _updatedAt,
    evidenceObservedAt: _evidenceObservedAt,
    mirroredEvidenceReceivedAt: _mirroredEvidenceReceivedAt,
    mirroredActivityReceivedAt: _mirroredActivityReceivedAt,
    observation: _observation,
    acceptedStatusSeq: _acceptedStatusSeq,
    replacedHostUpdatedAt: _replacedHostUpdatedAt,
    ...content
  } = entry
  return content
}

/** A repeated report: only its clocks and sequence moved, without changing whether the row is fresh. */
export function isDeliveryOnlyStatusChange(
  previous: AgentStatusEntry | undefined,
  current: AgentStatusEntry | undefined,
  now: number
): boolean {
  return (
    previous !== undefined &&
    current !== undefined &&
    // Rows label program statuses by where they came from.
    previous.observation?.origin === current.observation?.origin &&
    isAgentStatusFresh(previous, now) === isAgentStatusFresh(current, now) &&
    structuralValuesEqualIgnoringUndefined(
      withoutDeliveryFields(previous),
      withoutDeliveryFields(current)
    )
  )
}
