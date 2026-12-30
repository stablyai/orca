import type { OrcaProfileAuthStatus } from '../../../../shared/orca-profiles/orca-profiles'

export type UnexpectedSignoutGate = {
  authStatus: OrcaProfileAuthStatus | null
  persistedUIReady: boolean
  dismissedEventIds: readonly string[]
}

export function unexpectedSignoutEventIdOf(
  authStatus: OrcaProfileAuthStatus | null
): string | null {
  if (
    authStatus?.configured !== true ||
    authStatus.state !== 'reconnect-required' ||
    authStatus.cloud == null
  ) {
    return null
  }
  const eventId = authStatus.cloud.unexpectedSignoutEventId
  return typeof eventId === 'string' && eventId.length > 0 ? eventId : null
}

export function shouldShowUnexpectedSignoutCard(gate: UnexpectedSignoutGate): boolean {
  if (!gate.persistedUIReady) {
    return false
  }
  const eventId = unexpectedSignoutEventIdOf(gate.authStatus)
  if (eventId === null) {
    return false
  }
  return !gate.dismissedEventIds.includes(eventId)
}
