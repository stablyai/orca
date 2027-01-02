import { createContext, useState } from 'react'
import type { StructuredAgentHostClock } from '#shared/agent-session/view/live-read/structured-agent-session-reducer'

/** This client's clock minus the chat host's: a running clock whose start the host stamped subtracts it. */
export const NativeChatHostClockOffsetContext = createContext(0)

/** The offset from the host's latest stamp, held outside turns too: background work outlives them. */
export function useNativeChatHostClockOffset(
  hostClock: StructuredAgentHostClock | null | undefined
): number {
  const [held, setHeld] = useState(0)
  const offset = hostClock ? hostClock.receivedAt - hostClock.hostNow : 0
  // Delivery jitter must not move running clocks.
  if (!Number.isFinite(offset) || Math.abs(offset - held) < 1000) {
    return held
  }
  setHeld(offset)
  return offset
}
