import type { SelectionOutcome } from '#shared/agent-session/options/selection/structured-agent-session-selection-operations'

type AutoCompactWindowPick = {
  value: string
  send: (value: string) => Promise<SelectionOutcome>
  settled: (outcome: SelectionOutcome) => void
}

type Snapshot = {
  /** The pick to show in place of the host's last answer. */
  picked: string | null
  saving: boolean
}

const IDLE: Snapshot = { picked: null, saving: false }

/** One chat's picks, saved one at a time; a pick made while one is saving replaces any other waiting. */
function createAutoCompactWindowPicks() {
  let snapshot = IDLE
  let waiting: AutoCompactWindowPick | null = null
  const listeners = new Set<() => void>()
  const publish = (next: Snapshot): void => {
    snapshot = next
    listeners.forEach((listener) => listener())
  }
  const drain = async (): Promise<void> => {
    while (waiting) {
      const pick: AutoCompactWindowPick = waiting
      waiting = null
      const outcome = await pick.send(pick.value)
      // A newer pick took its place while it was saving, so its outcome no longer matters.
      if (!waiting) {
        publish(outcome.kind === 'accepted' ? { picked: pick.value, saving: false } : IDLE)
        pick.settled(outcome)
      }
    }
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    pick(next: AutoCompactWindowPick): void {
      waiting = next
      const draining = snapshot.saving
      publish({ picked: next.value, saving: true })
      if (!draining) {
        void drain()
      }
    },
    /** The host's options were read again: its answer now stands for a saved pick. */
    hostAnswered(): void {
      if (!snapshot.saving && snapshot.picked !== null) {
        publish(IDLE)
      }
    }
  }
}

const picksByChat = new WeakMap<object, ReturnType<typeof createAutoCompactWindowPicks>>()

/** Kept with the chat's selection controller, so closing the card or its pane loses no pick. */
export function autoCompactWindowPicksFor(
  controller: object
): ReturnType<typeof createAutoCompactWindowPicks> {
  let picks = picksByChat.get(controller)
  if (!picks) {
    picks = createAutoCompactWindowPicks()
    picksByChat.set(controller, picks)
  }
  return picks
}
