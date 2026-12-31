type Hold = { steps: number; released: boolean; silence?: NodeJS.Timeout }

// Only a move starts a timer. A lost driver cannot hold an update indefinitely.
const holds = new Map<string, Hold>()

export function chatMoveInstallHeld() {
  return holds.size > 0
}

/** A step that still works keeps the hold until it ends. */
export function releaseChatMoveInstall(id: string) {
  const hold = holds.get(id)
  if (hold?.steps) {
    hold.released = true
  } else {
    clearTimeout(hold?.silence)
    holds.delete(id)
  }
}

/** Holds updates while the step works, and for ten minutes of silence after it. */
export async function holdChatMoveInstall<T>(id: string, step: () => Promise<T>): Promise<T> {
  const hold = holds.get(id) ?? { steps: 0, released: false }
  holds.set(id, hold)
  clearTimeout(hold.silence)
  hold.steps++
  hold.released = false
  try {
    return await step()
  } finally {
    hold.steps--
    if (!hold.steps) {
      if (hold.released) {
        holds.delete(id)
      } else {
        hold.silence = setTimeout(() => releaseChatMoveInstall(id), 10 * 60_000).unref()
      }
    }
  }
}
