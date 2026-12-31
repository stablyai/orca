import { isBracketedPaste } from './paste/terminal-bracketed-paste'
import type { Terminal } from '@xterm/xterm'

// Public onData mixes typing/paste/mouse with synthetic query replies; only the private core user-input signal preserves provenance.
type TerminalWithCoreUserInput = {
  _core?: {
    coreService?: {
      onUserInput?: (listener: () => void) => { dispose?: unknown } | undefined
    }
  }
}

/** Subscribe only to real input; return null if core API is unavailable so callers retain historical onData tracking. */
export function subscribeToTerminalUserInput(
  terminal: Terminal,
  listener: () => void
): { dispose: () => void } | null {
  const coreService = (terminal as unknown as TerminalWithCoreUserInput)._core?.coreService
  if (!coreService || typeof coreService.onUserInput !== 'function') {
    return null
  }
  try {
    const subscription = coreService.onUserInput(listener)
    // Without usable disposal callers must keep fallback, or API drift silently disables input activity.
    if (subscription && typeof subscription.dispose === 'function') {
      return subscription as { dispose: () => void }
    }
    return null
  } catch {
    return null
  }
}

/** Pair xterm's data with its input provenance; without the core signal, wasUserInput is always false. */
export function subscribeToTerminalInputData(
  terminal: Terminal,
  listener: (data: string, wasUserInput: boolean) => void
): { hasUserInputSignal: boolean; dispose: () => void } {
  let pendingUserInput = false
  const userInput = subscribeToTerminalUserInput(terminal, () => {
    pendingUserInput = true
  })
  const dataInput = terminal.onData((data) => {
    const wasUserInput = pendingUserInput
    pendingUserInput = false
    listener(data, wasUserInput)
  })
  return {
    hasUserInputSignal: userInput !== null,
    dispose: () => {
      dataInput.dispose()
      userInput?.dispose()
    }
  }
}

// xterm fires onKey immediately before onData. Only a real keydown can confirm a held line.
export function trackTerminalKeyPress(terminal: Terminal) {
  let pending: { key: string; domEvent: KeyboardEvent } | undefined
  const record = (event: NonNullable<typeof pending>) => {
    if (
      event.domEvent.type === 'keydown' &&
      event.domEvent.isTrusted &&
      (event.domEvent.key === 'Enter' || event.domEvent.ctrlKey)
    ) {
      pending = event
      queueMicrotask(() => {
        if (pending === event) {
          pending = undefined
        }
      })
    }
  }
  const keys = terminal.onKey?.(record)
  return {
    record,
    take(data: string): 'press' | 'repeat' | 'bracketed' | undefined {
      const event = pending
      pending = undefined
      if (
        data.startsWith('\x1b[200~') &&
        data.endsWith('\x1b[201~') &&
        isBracketedPaste(terminal)
      ) {
        return 'bracketed'
      }
      return event?.key === data ? (event.domEvent.repeat ? 'repeat' : 'press') : undefined
    },
    dispose: () => keys?.dispose()
  }
}
