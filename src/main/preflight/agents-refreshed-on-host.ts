const agentRefreshListeners = new Set<(userInitiated: boolean) => number | void>()

/** An agent refresh is how a user says a CLI or its login changed; host caches drop on it. */
export function onAgentsRefreshedOnHost(
  listener: (userInitiated: boolean) => number | void
): () => void {
  agentRefreshListeners.add(listener)
  return () => agentRefreshListeners.delete(listener)
}

export function notifyAgentsRefreshedOnHost(userInitiated = false): number | undefined {
  let availabilityRevision: number | undefined
  agentRefreshListeners.forEach((listener) => {
    const reported = listener(userInitiated)
    if (typeof reported === 'number') {
      availabilityRevision = reported
    }
  })
  return availabilityRevision
}
