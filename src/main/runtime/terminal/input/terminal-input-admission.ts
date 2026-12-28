import type { TerminalViews } from '../view/terminal-views-contract'
import type { RuntimeTerminalWriteOptions } from './runtime-terminal-writer'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'

export type TerminalInputSource = 'desktop' | 'programmatic' | 'mobile' | 'legacy'
export class TerminalInputPausedError extends Error {}
export class TerminalInputPreparationError extends Error {}

type InputDriver = Pick<TerminalViews, 'getDriver'>

export function isTerminalInputPaused(
  views: InputDriver,
  ptyId: string,
  source: TerminalInputSource = 'programmatic'
): boolean {
  return source === 'desktop' && views.getDriver(ptyId).kind === 'mobile'
}

export function assertTerminalInputAdmitted(
  views: InputDriver,
  ptyId: string,
  source: TerminalInputSource = 'programmatic'
): void {
  if (isTerminalInputPaused(views, ptyId, source)) {
    throw new TerminalInputPausedError()
  }
}

export function createTerminalInputReservation(
  views: InputDriver,
  source: TerminalInputSource | undefined,
  reserveWrite: ((ptyId: string) => void) | undefined
): (ptyId: string) => void {
  let first = true
  return (ptyId) => {
    // Accepted input belongs to this operation through its chunks and first Enter.
    if (first) {
      assertTerminalInputAdmitted(views, ptyId, source)
      first = false
    }
    reserveWrite?.(ptyId)
  }
}

export function createTerminalWriteGuards(
  views: InputDriver,
  options: RuntimeTerminalWriteOptions,
  prepareInput: (ptyId: string) => Promise<void> | void,
  getGeneration: (ptyId: string) => number,
  payload?: string
): RuntimeTerminalWriteOptions {
  const reserve = createTerminalInputReservation(views, options.inputSource, options.reserveWrite)
  if (options.inputSource !== 'mobile' || options.inputKind !== 'driving') {
    return { ...options, reserveWrite: reserve }
  }
  // Compare the whole payload: signal bytes must not wait for focus, but text with a control suffix must.
  const needsFocus = payload !== '\x03' && payload !== '\x1c' && payload !== '\x1a'
  let reserved = false
  let preparation: { generation: number; floor: ReturnType<InputDriver['getDriver']> } | undefined
  const assertCurrent = (ptyId: string): void => {
    if (options.signal?.aborted) {
      throw new Error('request_aborted')
    }
    if (!preparation) {
      return
    }
    if (getGeneration(ptyId) !== preparation.generation) {
      throw new Error('terminal_handle_stale')
    }
    if (reserved && options.reserveWrite && views.getDriver(ptyId) !== preparation?.floor) {
      throw new Error('terminal_not_writable')
    }
  }
  return {
    ...options,
    beforeWrite: async (ptyId, data) => {
      assertCurrent(ptyId)
      if (!preparation) {
        const generation = getGeneration(ptyId)
        reserve(ptyId)
        reserved = true
        preparation = { generation, floor: views.getDriver(ptyId) }
        try {
          if (needsFocus) {
            const pending = prepareInput(ptyId)
            if (pending) {
              await waitForPromiseWithSignal(pending, options.signal)
            }
          }
        } catch (cause) {
          assertCurrent(ptyId)
          // Only a focus report may have reached the PTY; the keyboard bytes were never dispatched.
          throw new TerminalInputPreparationError('terminal_not_writable', { cause })
        }
      }
      assertCurrent(ptyId)
      await options.beforeWrite?.(ptyId, data)
      assertCurrent(ptyId)
    },
    reserveWrite: (ptyId) => {
      if (reserved) {
        reserved = false
      } else {
        reserve(ptyId)
      }
    }
  }
}
