import type { RunOutcome } from '../../contracts'
import { statedReset } from './reset-time'

// Anchored and short, so an agent reporting on usage limits is not mistaken for hitting one.
const LIMIT =
  /^\s*(claude( ai)? usage limit reached|you(['’]ve| have) (hit|reached) your (usage |session |weekly |5-hour )?limit)/i

/** The agent's last message read as the account running out of subscription usage, or null. */
export function usageLimitOutcome(
  message: string,
  now = new Date(),
  hostZone?: string
): RunOutcome | null {
  if (message.length > 300 || !LIMIT.test(message)) {
    return null
  }
  const epoch = /\|(\d{10})\b/.exec(message)?.[1]
  const reset = epoch
    ? { at: new Date(Number(epoch) * 1000).toISOString(), zone: hostZone }
    : statedReset(message, now, hostZone)
  return {
    kind: 'usage-limit',
    cost: 0,
    reason: message.trim(),
    resetsAt: reset?.at ?? null,
    ...(reset?.zone ? { resetZone: reset.zone } : {})
  }
}
