import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'

/** An undecided hold is `quiet` once its switch committed, or unless the provider knows another
 *  saved account could take the chat over; either way there is no switch to announce. */
export function undecidedSwitchHold(
  deps: StructuredAgentSessionMutationContext['deps'],
  id: string,
  entry?: { switched?: boolean }
): 'pending' | 'quiet' {
  const provider = deps.store.getRecord(id)?.provider
  const adapter = provider
    ? deps.usageLimitAutoContinue?.automaticSwitchAdapters?.get(provider)
    : undefined
  return entry?.switched || adapter?.hasOtherAccount?.() !== true ? 'quiet' : 'pending'
}
