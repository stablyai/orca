import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'

/** The live child's facts for a work read: one copy, so no capture can leave one out. */
export function structuredAgentSessionChildAuthority(
  child: Pick<StructuredAgentSessionProviderChild, 'fence' | 'heldSends' | 'waitingSends'>
): { fence: number; heldSends?: string[]; waitingSends?: string[] } {
  const held = child.heldSends?.()
  const waiting = child.waitingSends?.()
  return {
    fence: child.fence,
    heldSends: held && [...held],
    ...(waiting?.size ? { waitingSends: [...waiting] } : {})
  }
}
