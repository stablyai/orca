import type { RuntimeClientEvent } from '../../../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../../shared/workspace-layout/layout-owner-switch'

// Terminals each paired host put to sleep: the host's proof that the terminal a pane wakes into continues
// that pane, so keys typed during the wake may follow it. A restart or close never lands here (#10065).

const MAX_SLEPT_TERMINALS = 4_096
// Insertion-ordered so the oldest entry goes first past the bound.
const slept = new Set<string>()

const keyOf = (environmentId: string, handle: string): string => `${environmentId}\0${handle}`

export function applyHostSleptTerminals(
  environmentId: string,
  event: Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }>
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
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

/** The host serves this terminal live again, so a later restart of it is not a wake (#10065). */
export function forgetHostSleptTerminal(environmentId: string, handle: string): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  slept.delete(keyOf(environmentId, handle))
}

/** Whether the host committed this terminal to sleep. */
export function isHostSleptTerminal(environmentId: string, handle: string): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return false
  }
  return slept.has(keyOf(environmentId, handle))
}

export function resetHostSleptTerminalsForTests(): void {
  slept.clear()
}
