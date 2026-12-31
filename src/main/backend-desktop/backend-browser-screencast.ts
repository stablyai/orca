import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { BACKEND_BROWSER_VIEWER } from '#shared/backend/backend-runtime-contract'
import type { BrowserCommandRequest } from '../backend/backend-browser-commands'
import type { ViewerMessage } from '../backend/backend-browser-screencast'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'

export async function runDesktopBrowserScreencast(
  commands: RuntimeBrowserCommands,
  request: BrowserCommandRequest,
  control: BackendPortRpc,
  signal: AbortSignal
): Promise<void> {
  const { viewer, caller } = request
  if (
    !viewer?.pairedDeviceId ||
    caller?.caller?.kind !== 'paired-device' ||
    caller.caller.deviceId !== viewer.pairedDeviceId
  ) {
    throw new Error('A paired browser viewer is required.')
  }
  const { id, pairedDeviceId, isBotShare } = viewer
  const lifetime = new AbortController()
  const closed = AbortSignal.any([signal, lifetime.signal])
  const send = (data: ViewerMessage['data']) =>
    control.call(BACKEND_BROWSER_VIEWER, { id, data }, closed, { idleExempt: true })
  let sending = false
  let open = false
  const stop = () => lifetime.abort()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop receives the core's parsed browser.screencast parameters.
  const params = request.args[0] as Parameters<RuntimeBrowserCommands['browserScreencast']>[0]
  const capture = await commands.browserScreencast(params, {
    pairedDeviceId,
    isBotShare,
    sendBinary(bytes) {
      if (!open || sending || closed.aborted) {
        return 'backlogged'
      }
      sending = true
      void send(bytes).then(() => {
        sending = false
      }, stop)
      return true
    },
    emit(event) {
      if (!closed.aborted) {
        void send(event).catch(stop)
      }
    }
  })
  const leave = () => capture.session.stop()
  if (closed.aborted) {
    leave()
  } else {
    closed.addEventListener('abort', leave, { once: true })
  }
  try {
    closed.throwIfAborted()
    await send(capture.ready)
    closed.throwIfAborted()
    open = true
    capture.flushPendingFrame()
    capture.startViewerEvents()
    await capture.session.done
  } finally {
    stop()
  }
}
