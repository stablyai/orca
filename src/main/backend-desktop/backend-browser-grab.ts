import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { BACKEND_BROWSER_VIEWER } from '#shared/backend/backend-runtime-contract'
import type { BrowserGuestDocumentEvent } from '#shared/browser/annotations/browser-guest-document-event'
import type { BrowserCommandRequest } from '../backend/backend-browser-commands'
import type { GuestDocumentMessage } from '../backend/backend-browser-screencast'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'

export async function runDesktopBrowserGrabWatch(
  commands: RuntimeBrowserCommands,
  request: BrowserCommandRequest,
  control: BackendPortRpc,
  signal: AbortSignal
): Promise<void> {
  const id = request.viewer?.id
  if (!id) {
    throw new Error('A browser viewer is required.')
  }
  const lifetime = new AbortController()
  const closed = AbortSignal.any([signal, lifetime.signal])
  let waiting: BrowserGuestDocumentEvent[] = []
  let sending: Promise<void> | undefined
  const flush = async (): Promise<void> => {
    for (let event = waiting.shift(); event; event = waiting.shift()) {
      const message: GuestDocumentMessage = { id, event }
      await control.call(BACKEND_BROWSER_VIEWER, message, closed, { idleExempt: true })
    }
    sending = undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop receives the core's parsed browser.grab.watch parameters.
  const params = request.args[0] as Parameters<RuntimeBrowserCommands['browserGrabWatch']>[0]
  await commands.browserGrabWatch(
    params,
    (event) => {
      // Only the newest of each kind waits, and a new document replaces everything before it.
      waiting =
        event.type === 'documentStart' ? [] : waiting.filter(({ type }) => type !== event.type)
      waiting.push(event)
      sending ??= flush().catch(() => lifetime.abort())
    },
    closed
  )
  await sending
}
