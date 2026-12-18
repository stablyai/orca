const MAX_TRACKED_CALLS = 4096
// Before a legacy alias is resolved we only know which chat owns the call.
const validating = new Map<string, string>()
const exclusive = new Set<string>()

// Take the entire lineage before stopping any provider. No waiting inside a conversation lane.
export function tryLockMcpAppChats(sessionIds: readonly string[]) {
  const chats = new Set(sessionIds)
  if (
    sessionIds.some((id) => exclusive.has(id)) ||
    Array.from(validating.values()).some((id) => chats.has(id))
  ) {
    return null
  }
  for (const id of chats) {
    exclusive.add(id)
  }
  return {
    [Symbol.dispose]() {
      for (const id of chats) {
        exclusive.delete(id)
      }
    }
  }
}

export function checkMcpAppAdmission(view: string) {
  if (validating.has(view)) {
    throw new Error('A tool call from this view is still running.')
  }
}

export function reserveMcpAppAdmission(view: string, sessionId: string) {
  if (exclusive.has(sessionId)) {
    throw new Error('This chat or a tool receipt is being cleared.')
  }
  checkMcpAppAdmission(view)
  if (validating.size >= MAX_TRACKED_CALLS) {
    throw new Error('Too many pending tool calls.')
  }
  validating.set(view, sessionId)
  return {
    [Symbol.dispose]() {
      validating.delete(view)
    }
  }
}
