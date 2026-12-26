import type { RuntimeClientEvent } from '../../../../../../../shared/remote-runtime/session-graph/runtime-client-events'

// Terminals each paired host put to sleep: the host's proof that the terminal a pane wakes into continues
// that pane, so keys typed during the wake may follow it. A restart or close never lands here (#10065).

const MAX_SLEPT_TERMINALS = 4_096
// Insertion-ordered so the oldest entry goes first past the bound.
const slept = new Set<string>()
// Narrower than `slept`: cleared on `woken` too so liveness reads never confuse a woken reused handle.
const currentlySlept = new Set<string>()

const keyOf = (environmentId: string, handle: string): string => `${environmentId}\0${handle}`

export function applyHostSleptTerminals(
  environmentId: string,
  event: Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }>
): void {
  for (const handle of event.terminalHandles) {
    const key = keyOf(environmentId, handle)
    if (event.phase === 'committed') {
      slept.delete(key)
      slept.add(key)
      currentlySlept.delete(key)
      currentlySlept.add(key)
    } else if (event.phase === 'cancelled') {
      slept.delete(key)
      currentlySlept.delete(key)
    } else if (event.phase === 'woken') {
      currentlySlept.delete(key)
    }
  }
  while (slept.size > MAX_SLEPT_TERMINALS) {
    slept.delete(slept.values().next().value!)
  }
  while (currentlySlept.size > MAX_SLEPT_TERMINALS) {
    currentlySlept.delete(currentlySlept.values().next().value!)
  }
}

/** The host serves this terminal live again, so a later restart of it is not a wake (#10065). */
export function forgetHostSleptTerminal(environmentId: string, handle: string): void {
  const key = keyOf(environmentId, handle)
  slept.delete(key)
  currentlySlept.delete(key)
}

/** Whether the host committed this terminal to sleep. */
export function isHostSleptTerminal(environmentId: string, handle: string): boolean {
  return slept.has(keyOf(environmentId, handle))
}

/** Whether the host currently holds this terminal asleep (cleared on wake or cancel). */
export function isHostTerminalCurrentlySlept(environmentId: string, handle: string): boolean {
  return currentlySlept.has(keyOf(environmentId, handle))
}

export function resetHostSleptTerminalsForTests(): void {
  slept.clear()
  currentlySlept.clear()
}
