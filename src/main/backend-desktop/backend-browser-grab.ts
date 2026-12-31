import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { BACKEND_BROWSER_VIEWER } from '#shared/backend/backend-runtime-contract'
import type { BrowserGuestDocumentEvent } from '#shared/browser/annotations/browser-guest-document-event'
import type { BrowserCommandRequest } from '../backend/backend-browser-commands'
import type { GrabViewerMessage } from '../backend/backend-browser-screencast'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'

function grabViewer(request: BrowserCommandRequest, control: BackendPortRpc, signal: AbortSignal) {
  const id = request.viewer?.id
  if (!id) {
    throw new Error('A browser viewer is required.')
  }
  const lifetime = new AbortController()
  const closed = AbortSignal.any([signal, lifetime.signal])
  const send = async (message: GrabViewerMessage): Promise<void> => {
    try {
      await control.call(BACKEND_BROWSER_VIEWER, message, closed, { idleExempt: true })
    } catch (error) {
      lifetime.abort()
      throw error
    }
  }
  return { id, closed, send }
}

/** Stays open while the picker is armed; the page outlives both the viewer and the backend. */
export async function runDesktopBrowserGrabHold(
  commands: RuntimeBrowserCommands,
  request: BrowserCommandRequest,
  control: BackendPortRpc,
  signal: AbortSignal
): Promise<unknown> {
  const { id, closed, send } = grabViewer(request, control, signal)
  const released = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop receives the core's parsed browser.grab.setMode parameters.
  const params = request.args[0] as Parameters<RuntimeBrowserCommands['browserGrabSetMode']>[0]
  const armed = await commands.browserGrabSetMode(params, closed, { released: released.resolve })
  if (armed.ok) {
    await send({ id, armed })
    await released.promise
  }
  return armed
}

export async function runDesktopBrowserGrabWatch(
  commands: RuntimeBrowserCommands,
  request: BrowserCommandRequest,
  control: BackendPortRpc,
  signal: AbortSignal
): Promise<void> {
  const { id, closed, send } = grabViewer(request, control, signal)
  let waiting: BrowserGuestDocumentEvent[] = []
  let sending: Promise<void> | undefined
  const flush = async (): Promise<void> => {
    for (let event = waiting.shift(); event; event = waiting.shift()) {
      await send({ id, event })
    }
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
      sending ??= flush()
        .catch(() => {})
        .finally(() => (sending = undefined))
    },
    closed
  )
  await sending
}
