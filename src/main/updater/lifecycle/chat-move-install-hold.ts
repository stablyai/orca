// Only a move starts a timer. A lost driver cannot hold an update indefinitely.
const holds = new Map<string, NodeJS.Timeout>()

export function chatMoveInstallHeld() {
  return holds.size > 0
}

export function releaseChatMoveInstall(id: string) {
  clearTimeout(holds.get(id))
  holds.delete(id)
}

export function holdChatMoveInstall(id: string) {
  const current = holds.get(id)
  if (current) {
    current.refresh()
  } else {
    holds.set(id, setTimeout(() => releaseChatMoveInstall(id), 10 * 60_000).unref())
  }
}
