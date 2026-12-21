import type { OrcaRuntimeService } from '../../orca-runtime'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'

export type TerminalInputSource = 'desktop' | 'programmatic' | 'mobile' | 'legacy'
export class TerminalInputPausedError extends Error {}

type InputDriver = Pick<OrcaRuntimeService, 'getDriver'>

export function isTerminalInputPaused(
  runtime: InputDriver,
  ptyId: string,
  source: TerminalInputSource = 'programmatic'
): boolean {
  return source === 'desktop' && runtime.getDriver(ptyId).kind === 'mobile'
}

export function assertTerminalInputAdmitted(
  runtime: InputDriver,
  ptyId: string,
  source: TerminalInputSource = 'programmatic'
): void {
  if (isTerminalInputPaused(runtime, ptyId, source)) {
    throw new TerminalInputPausedError()
  }
}

/** A mobile driver's webview never focuses, so it never emits ESC[I itself; claim focus back before its first driving bytes, after the write's own preconditions pass. */
export function createMobileFocusGainBeforeWrite(
  reportFocusGained: (ptyId: string) => Promise<void>,
  options: {
    inputSource?: TerminalInputSource
    inputKind: TerminalInputKind
    beforeWrite?: (ptyId: string, data?: string) => void | Promise<void>
    revalidateBeforeWrite?: (ptyId: string) => void | Promise<void>
  }
): (ptyId: string, data?: string) => Promise<void> {
  let gained = false
  return async (ptyId, data) => {
    await options.beforeWrite?.(ptyId, data)
    if (!gained && options.inputSource === 'mobile' && options.inputKind === 'driving') {
      gained = true
      await reportFocusGained(ptyId)
      // The gain report awaited above; the binding/cancellation it pre-dates may have moved.
      await options.revalidateBeforeWrite?.(ptyId)
    }
  }
}

export function createTerminalInputReservation(
  runtime: InputDriver,
  source: TerminalInputSource | undefined,
  reserveWrite: ((ptyId: string) => void) | undefined
): (ptyId: string) => void {
  let first = true
  return (ptyId) => {
    // Accepted input belongs to this operation through its chunks and first Enter.
    if (first) {
      assertTerminalInputAdmitted(runtime, ptyId, source)
      first = false
    }
    reserveWrite?.(ptyId)
  }
}
