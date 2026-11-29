import type { RuntimeClientEvent } from '../../../../../../../shared/remote-runtime/session-graph/runtime-client-events'

// Terminals each paired host put to sleep: the host's proof that the terminal a pane wakes into continues
// that pane, so keys typed during the wake may follow it. A restart or close never lands here (#10065).

const MAX_SLEPT_TERMINALS = 4_096
// Insertion-ordered so the oldest entry goes first past the bound; a woken handle stays slept for good.
const slept = new Set<string>()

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
    } else if (event.phase === 'cancelled') {
      slept.delete(key)
    }
  }
  while (slept.size > MAX_SLEPT_TERMINALS) {
    slept.delete(slept.values().next().value!)
  }
}

/** Whether the host committed this terminal to sleep. */
export function isHostSleptTerminal(environmentId: string, handle: string): boolean {
  return slept.has(keyOf(environmentId, handle))
}

export function resetHostSleptTerminalsForTests(): void {
  slept.clear()
}
