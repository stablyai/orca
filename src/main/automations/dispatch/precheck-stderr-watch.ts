import { createPrecheckUncaughtExceptionScanner } from '../../../shared/automations/launch/automation-precheck'

/** Feeds stderr to its bounded sink and scans all of it for an uncaught-exception line. */
export function watchPrecheckStderr(sink: { write: (chunk: Buffer) => void }): {
  write: (chunk: Buffer) => void
  seen: () => boolean
} {
  const scanner = createPrecheckUncaughtExceptionScanner()
  return {
    write: (chunk) => {
      sink.write(chunk)
      // Latin-1 maps each byte to one character, enough for the ASCII lines the scanner looks for.
      scanner.write(chunk.toString('latin1'))
    },
    seen: scanner.seen
  }
}
