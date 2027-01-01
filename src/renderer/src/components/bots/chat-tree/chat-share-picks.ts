// What was last ticked for each chat, and the order it reaches the host in, whichever menu it was ticked in.
export type ChatShare = { everyone: boolean; accountIds: readonly string[] }

// The list's next read can take a second, and ticking again meanwhile must start from the last tick.
const KEPT_MS = 5_000

const picks = new Map<string, ChatShare>()
const sending = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

function setPick(key: string, pick: ChatShare | null): void {
  if (pick) {
    picks.set(key, pick)
  } else {
    picks.delete(key)
  }
  listeners.forEach((listener) => listener())
}

export function subscribeToChatSharePicks(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** A tick the chat's list may not show yet. */
export const chatSharePick = (key: string): ChatShare | undefined => picks.get(key)

/** Sends the chat's ticks one after the other, so the last one counts. Rejects when this one failed. */
export function sendChatSharePick(
  key: string,
  pick: ChatShare,
  send: () => Promise<unknown>
): Promise<void> {
  const forget = (): void => {
    if (picks.get(key) === pick) {
      setPick(key, null)
    }
  }
  setPick(key, pick)
  const sent = (sending.get(key) ?? Promise.resolve()).then(send).then(
    () => void setTimeout(forget, KEPT_MS),
    (error: unknown) => {
      forget()
      throw error
    }
  )
  const settled = sent
    .catch(() => {})
    .then(() => {
      if (sending.get(key) === settled) {
        sending.delete(key)
      }
    })
  sending.set(key, settled)
  return sent
}
