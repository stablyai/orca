import type { StructuredAgentSessionLifetimeContext } from './structured-agent-session-host-lifetime'

/** Dispatches a chat's agent still owes, by the record's open dispatch or the provider's own hold. */
export function structuredAgentSessionDispatchHolds(
  deps: () => StructuredAgentSessionLifetimeContext['deps']
) {
  return {
    hasOpenDispatch: (sessionId: string): boolean => {
      const record = deps().store.getConversation(sessionId)
      return record !== null && deps().hasOpenDispatch?.(record) === true
    },
    providerHoldsDispatch: (sessionId: string): boolean =>
      deps().adapter.holdsDispatch?.(sessionId) === true
  }
}
