/** Live agents: engine claims/running tickets, or open agent sessions — whichever is higher. */
export function resolveLiveAgentCount(engineRunningAgents: number, openSessions: number): number {
  return Math.max(Math.max(0, engineRunningAgents), Math.max(0, openSessions))
}
