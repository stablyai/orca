/** When one outage's re-arms of a given-up SSH reconnect ladder may start, counted from the last
 *  re-arm (or from when the outage was first seen given up): five ladders in the first 48 minutes. */
const SSH_REARM_DELAYS_MS = [60_000, 120_000, 300_000, 600_000, 1_800_000]
/** Then one an hour until SSH connects, so a host back after a long outage reconnects on its own. */
const SSH_REARM_REPEAT_MS = 3_600_000

/** SSH target id → re-arms spent in its current outage, and when the last one (or the outage) began. */
const rearmsByTarget = new Map<string, { spent: number; at: number }>()

/** Whether a given-up ladder for `targetId` may be re-armed at `now`; the first ask starts the outage. */
export function isSshRearmDue(targetId: string, now: number): boolean {
  const outage = rearmsByTarget.get(targetId) ?? { spent: 0, at: now }
  rearmsByTarget.set(targetId, outage)
  return now - outage.at >= (SSH_REARM_DELAYS_MS[outage.spent] ?? SSH_REARM_REPEAT_MS)
}

export function recordSshRearm(targetId: string, now: number): void {
  const outage = rearmsByTarget.get(targetId)
  if (outage) {
    outage.spent += 1
    outage.at = now
  }
}

/** SSH connected: the host's next outage gets every re-arm again, whoever saw it connect. */
export function resetSshRearms(targetId: string): void {
  rearmsByTarget.delete(targetId)
}
