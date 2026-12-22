/**
 * Agents of one kind, working or waiting for a person: what the engine counts, or the open sessions,
 * whichever is higher. A session whose ticket's agent waits belongs to the waiting ones only.
 */
export function resolveLiveAgentCount(engineAgents: number, openSessions: number): number {
  return Math.max(Math.max(0, engineAgents), Math.max(0, openSessions))
}
