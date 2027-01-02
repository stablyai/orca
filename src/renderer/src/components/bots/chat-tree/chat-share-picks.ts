// What was last ticked for each chat, and the order it reaches the host in, whichever menu it was ticked in.
export type ChatShare = { everyone: boolean; accountIds: readonly string[] }

// The list's next read can take a second, and ticking again meanwhile must start from the last tick.
const KEPT_MS = 5_000

const picks = new Map<string, ChatShare>()
/** The last one the host took, while the list may not show it yet. */
const taken = new Map<string, ChatShare>()
/** Each chat's last tick, to tell a late answer about an earlier one. */
const lastTick = new Map<string, ChatShare>()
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

/** Takes it as the host's until the list had time to show it. */
function setTaken(key: string, pick: ChatShare): void {
  taken.set(key, pick)
  setTimeout(() => {
    if (taken.get(key) === pick) {
      taken.delete(key)
    }
    if (picks.get(key) === pick) {
      setPick(key, null)
    }
  }, KEPT_MS)
}

async function showWhatHostHas(
  key: string,
  failed: ChatShare,
  readBack: () => Promise<ChatShare | null>
): Promise<void> {
  const now = await readBack().catch(() => null)
  if (now && lastTick.get(key) === failed) {
    setTaken(key, now)
    setPick(key, now)
  }
}

/** Sends the chat's ticks one after the other, so the last one counts. Rejects when this one failed; the
 *  host may have taken it all the same, so it is asked (`readBack`). */
export function sendChatSharePick(
  key: string,
  pick: ChatShare,
  send: () => Promise<unknown>,
  readBack: () => Promise<ChatShare | null>
): Promise<void> {
  lastTick.set(key, pick)
  setPick(key, pick)
  const sent = (sending.get(key) ?? Promise.resolve()).then(send).then(
    () => setTaken(key, pick),
    (error: unknown) => {
      if (lastTick.get(key) === pick) {
        setPick(key, taken.get(key) ?? null)
        void showWhatHostHas(key, pick, readBack)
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
