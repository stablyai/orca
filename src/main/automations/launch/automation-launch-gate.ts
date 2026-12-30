// Every automation launch path receives one gate and asks it right before it starts an agent, sends a
// prompt, or delivers results, so a run that already failed (a launch step timed out) never acts late.

import type { AutomationLaunch } from './automation-launch'

const WITHDRAWN = 'This run had already failed to start, so Orca withdrew it.'

export class AutomationLaunchWithdrawnError extends Error {
  constructor() {
    super(WITHDRAWN)
    this.name = 'AbortError'
  }
}

export type AutomationLaunchGate = {
  /** Aborted once the gate is found closed; for launch steps that take a signal. */
  readonly signal: AbortSignal
  /** False, never throwing, once the run stopped waiting on this launch. */
  open(): boolean
  /** Throws AutomationLaunchWithdrawnError when the gate is closed. */
  check(): void
  /** Asked right before a terminal is requested or typed into, which can't be taken back: throws
   *  like `check`, else a step limit that runs out later waits for the answer. */
  begin(): void
  /** The agent took the prompt: a step limit that runs out after this records this launch instead
   *  of failing the run, so optional lookups after acceptance never decide its outcome. */
  accept(launch: AutomationLaunch): void
}

/** `stillWaiting` is read synchronously; a throw counts as no longer waiting. */
export function createAutomationLaunchGate(
  stillWaiting: () => boolean
): AutomationLaunchGate & {
  withdraw(): void
  begun(): boolean
  accepted(): AutomationLaunch | null
} {
  const controller = new AbortController()
  let accepted: AutomationLaunch | null = null
  let begun = false
  const withdraw = (): void => {
    if (!controller.signal.aborted) {
      controller.abort(new AutomationLaunchWithdrawnError())
    }
  }
  const open = (): boolean => {
    if (controller.signal.aborted) {
      return false
    }
    let waiting = false
    try {
      waiting = stillWaiting()
    } catch {
      waiting = false
    }
    if (!waiting) {
      withdraw()
    }
    return waiting
  }
  const check = (): void => {
    if (!open()) {
      throw new AutomationLaunchWithdrawnError()
    }
  }
  return {
    signal: controller.signal,
    open,
    check,
    begin: () => {
      check()
      begun = true
    },
    begun: () => begun,
    withdraw,
    accept: (launch) => {
      accepted ??= launch
    },
    accepted: () => accepted
  }
}
