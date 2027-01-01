// What was last ticked for each chat, and the order it reaches the host in, whichever menu it was ticked in.
export type ChatShare = { everyone: boolean; accountIds: readonly string[] }

// The list's next read can take a second, and ticking again meanwhile must start from the last tick.
const KEPT_MS = 5_000

const picks = new Map<string, ChatShare>()
/** The last one the host took, while the list may not show it yet. */
const taken = new Map<string, ChatShare>()
/** The chat's list as it was for a tick that failed. The host may have taken that one all the same, so the
 *  list counts again as soon as it changes. */
const failedOver = new Map<string, { listed: unknown }>()
const sending = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

function setPick(key: string, pick: ChatShare | null, failed?: { listed: unknown }): void {
  if (pick && failed) {
    failedOver.set(key, failed)
  } else {
    failedOver.delete(key)
  }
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

/** A tick the chat's list (`listed`, compared by reference) may not show yet. */
export function chatSharePick(key: string, listed?: unknown): ChatShare | undefined {
  const failed = failedOver.get(key)
  return failed && failed.listed !== listed ? undefined : picks.get(key)
}

/** Sends the chat's ticks one after the other, so the last one counts. Rejects when this one failed. */
export function sendChatSharePick(
  key: string,
  pick: ChatShare,
  send: () => Promise<unknown>,
  listed?: unknown
): Promise<void> {
  const forgetTaken = (): void => {
    if (taken.get(key) === pick) {
      taken.delete(key)
    }
    if (picks.get(key) === pick) {
      setPick(key, null)
    }
  }
  setPick(key, pick)
  const sent = (sending.get(key) ?? Promise.resolve()).then(send).then(
    () => {
      taken.set(key, pick)
      setTimeout(forgetTaken, KEPT_MS)
    },
    (error: unknown) => {
      if (picks.get(key) === pick) {
        setPick(key, taken.get(key) ?? null, { listed })
      }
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
