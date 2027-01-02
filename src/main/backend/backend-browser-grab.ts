import type { BrowserSetGrabModeResult } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserCommandName } from '../runtime/browser/commands/browser-command-arguments'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { PendingGrabEnables } from '../runtime/browser/commands/browser-grab-pending-enables'
import {
  PageAdmissionCancelledError,
  pageAdmissionSignal
} from '../runtime/browser/commands/browser-page-admission-cancel'

/** Tracks an enable from before its workspace lookup, so a cancel cannot overtake it. */
export function backendBrowserGrab(
  forward: (command: BrowserCommandName, args: unknown[]) => Promise<unknown>
): Pick<RuntimeBrowserCommands, 'browserGrabSetMode' | 'browserGrabCancel'> {
  const pending = new PendingGrabEnables()
  return {
    browserGrabSetMode: (params, signal) =>
      pending.admit(params, async () => {
        const cancelled = pageAdmissionSignal(params)
        const ends = [signal, cancelled].filter((end) => end !== undefined)
        try {
          const result = await forward('browserGrabSetMode', [params, AbortSignal.any(ends)])
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop answers with this command's result.
          return result as BrowserSetGrabModeResult
        } catch (error) {
          throw cancelled?.aborted ? new PageAdmissionCancelledError() : error
        }
      }),
    browserGrabCancel: (params) => {
      const cancelled = pending.cancel(params)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop answers with this command's result.
      const result = forward('browserGrabCancel', [params]) as Promise<{ cancelled: boolean }>
      return cancelled
        ? result.then(
            () => ({ cancelled }),
            () => ({ cancelled })
          )
        : result
    }
  }
}
