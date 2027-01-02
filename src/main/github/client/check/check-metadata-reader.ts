import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import type { GhExecOptions } from './../github-exec-scope'
import { waitForCheckDetailsResolution } from './check-details-abort'
import { runCheckDetailsCall } from './check-details-admission-lifetime'

export type CheckMetadataReader = {
  fetch: (argv: string[], signal?: AbortSignal) => Promise<{ stdout: string; stderr: string }>
  waitPrevious: (signal?: AbortSignal) => Promise<void>
}

/** Runs `gh` reads one at a time: each waits until the process of the one before has ended. */
export function createCheckMetadataReader(
  ghOptions: GhExecOptions,
  requestSignal: AbortSignal,
  retainUntil: (terminated: Promise<void>) => void
): CheckMetadataReader {
  let previous: Promise<void> = Promise.resolve()
  const waitPrevious = (signal = requestSignal): Promise<void> =>
    waitForCheckDetailsResolution(previous, signal)
  return {
    waitPrevious,
    fetch: async (argv, signal = requestSignal) => {
      await waitPrevious(signal)
      const call = runCheckDetailsCall(
        (hooks) => ghExecFileAsync(argv, { ...ghOptions, signal }, hooks),
        signal,
        retainUntil
      )
      previous = call.terminated
      return call.result
    }
  }
}
