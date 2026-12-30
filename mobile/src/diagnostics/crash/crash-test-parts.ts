import { OrcaCrashCapture } from '../../../modules/orca-crash-capture/src'

// A repeat on one build is asked about once, so each test crash is its own.
export const crashTestRun = (): string => Math.random().toString(36).slice(2, 6)

/** Null on a phone without the native crash capture. */
export const crashNativeCode: (() => void) | null = OrcaCrashCapture
  ? () => OrcaCrashCapture?.crashForTest()
  : null

/** Outside React, so no boundary catches it and React Native ends the process. */
export function crashApp(): void {
  setTimeout(() => {
    throw new Error(`Orca crash test: fatal JS error ${crashTestRun()}`)
  }, 0)
}
