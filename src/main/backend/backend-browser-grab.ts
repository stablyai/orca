import { randomUUID } from 'node:crypto'
import type { BrowserSetGrabModeResult } from '#shared/browser/element-grab/browser-grab-types'
import type { BrowserCommandName } from '../runtime/browser/commands/browser-command-arguments'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import { PendingGrabEnables } from '../runtime/browser/commands/browser-grab-pending-enables'
import {
  PageAdmissionCancelledError,
  pageAdmissionSignal
} from '../runtime/browser/commands/browser-page-admission-cancel'
import type { GrabViewerMessage } from './backend-browser-screencast'

type Forward = (
  command: BrowserCommandName,
  args: unknown[],
  onMessage?: (message: GrabViewerMessage) => void
) => Promise<unknown>

/** An armed picker is one open call to the desktop, ended by its viewer, its page or this process. */
export function backendBrowserGrab(
  forward: Forward
): Pick<RuntimeBrowserCommands, 'browserGrabSetMode' | 'browserGrabCancel'> {
  // Tracked before the workspace lookup, so a cancel cannot overtake its enable.
  const pending = new PendingGrabEnables()
  return {
    browserGrabSetMode: (params, signal, viewer) =>
      pending.admit(params, async () => {
        if (!params.enabled) {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop answers with this command's result.
          return (await forward('browserGrabSetMode', [params, signal])) as BrowserSetGrabModeResult
        }
        const id = `browser-grab:${randomUUID()}`
        const left = new AbortController()
        const cancelled = pageAdmissionSignal(params)
        const ends = [left.signal, signal, cancelled].filter((end) => end !== undefined)
        const armed = Promise.withResolvers<BrowserSetGrabModeResult>()
        viewer?.subscriptions?.register(id, () => left.abort(), viewer.connectionId)
        const held = forward(
          'browserGrabSetMode',
          [params, AbortSignal.any(ends)],
          (message) => 'armed' in message && armed.resolve(message.armed)
        ).finally(() => viewer?.subscriptions?.cleanup(id))
        try {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop answers with this command's result.
          return (await Promise.race([armed.promise, held])) as BrowserSetGrabModeResult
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
