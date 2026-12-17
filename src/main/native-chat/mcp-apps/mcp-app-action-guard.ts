// Only in-flight lookups need tracking. A row can change while the host is resolving its agent.
type Action = { itemId: string; viewId?: string }
const pending = new Map<string, Set<Action>>()
const replacements = new Map<string, number>()

export function replacingMcpAppEpoch(sessionId: string): boolean {
  return replacements.has(sessionId)
}

export function pauseMcpAppActions(sessionId: string): () => void {
  pending.delete(sessionId)
  replacements.set(sessionId, (replacements.get(sessionId) ?? 0) + 1)
  return () => {
    const remaining = (replacements.get(sessionId) ?? 1) - 1
    if (remaining) {
      replacements.set(sessionId, remaining)
    } else {
      replacements.delete(sessionId)
    }
  }
}

export function guardMcpAppAction(sessionId: string, itemId: string, viewId: string | undefined) {
  if (replacingMcpAppEpoch(sessionId)) {
    throw new Error('The conversation is changing.')
  }
  const actions = pending.get(sessionId) ?? new Set<Action>()
  pending.set(sessionId, actions)
  const action = { itemId, viewId }
  actions.add(action)
  return {
    check() {
      if (!pending.get(sessionId)?.has(action)) {
        throw new Error('This app view has changed.')
      }
    },
    [Symbol.dispose]() {
      actions.delete(action)
      if (!actions.size && pending.get(sessionId) === actions) {
        pending.delete(sessionId)
      }
    }
  }
}

export function invalidateMcpAppActions(
  sessionId: string,
  itemId?: string,
  app?: { viewId?: string }
): void {
  if (itemId === undefined) {
    pending.delete(sessionId)
    return
  }
  const actions = pending.get(sessionId)
  if (actions) {
    for (const action of actions) {
      if (action.itemId === itemId && (!app || action.viewId !== app.viewId)) {
        actions.delete(action)
      }
    }
  }
}

export function hasMcpAppActions(sessionId: string): boolean {
  return pending.has(sessionId)
}
