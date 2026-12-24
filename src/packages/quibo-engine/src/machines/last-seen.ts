/** When a computer last showed itself. One that runs agents must do so with heartbeats. */
export function lastSeen(machine: {
  runAgents: boolean
  lastSeenAt: string | null
  lastConnectedAt?: string | null
}): string | null {
  const { runAgents, lastSeenAt, lastConnectedAt } = machine
  if (runAgents || !lastConnectedAt) {
    return lastSeenAt
  }
  return !lastSeenAt || Date.parse(lastConnectedAt) > Date.parse(lastSeenAt)
    ? lastConnectedAt
    : lastSeenAt
}
