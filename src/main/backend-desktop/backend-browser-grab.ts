import { AsyncResource } from 'node:async_hooks'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { BACKEND_BROWSER_VIEWER } from '#shared/backend/backend-runtime-contract'
import type { BrowserCommandRequest } from '../backend/backend-browser-commands'
import type { GuestDocumentMessage } from '../backend/backend-browser-screencast'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'

type GrabParams = Parameters<RuntimeBrowserCommands['browserGrabCancel']>[0] & { enabled?: boolean }
type ArmedPage = { requestId?: string; cancel: () => void }

const armedPages = new WeakMap<AbortSignal, Map<string, ArmedPage>>()

function armedPagesFor(connection: AbortSignal): Map<string, ArmedPage> {
  let pages = armedPages.get(connection)
  if (!pages) {
    const created = new Map<string, ArmedPage>()
    pages = created
    armedPages.set(connection, created)
    connection.addEventListener('abort', () => created.forEach(({ cancel }) => cancel()), {
      once: true
    })
  }
  return pages
}

/** The page outlives the backend, so a picker armed for one of its viewers is cancelled with it. */
export async function cancelGrabOnDisconnect(
  commands: RuntimeBrowserCommands,
  request: BrowserCommandRequest,
  connection: AbortSignal,
  run: () => unknown
): Promise<unknown> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop receives the core's parsed browser.grab parameters.
  const { page, worktree, requestId, enabled } = request.args[0] as GrabParams
  const key = JSON.stringify([page, worktree])
  const value = await run()
  const pages = armedPagesFor(connection)
  if (!enabled) {
    if (requestId === undefined || pages.get(key)?.requestId === requestId) {
      pages.delete(key)
    }
    return value
  }
  if (value && typeof value === 'object' && 'ok' in value && value.ok) {
    // The cancel resolves its page from this call's workspace snapshot.
    const cancel = AsyncResource.bind((): void => {
      void commands.browserGrabCancel({ page, worktree, requestId }).catch(() => {})
    })
    pages.set(key, { requestId, cancel })
    if (connection.aborted) {
      cancel()
    }
  }
  return value
}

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
  // One message at a time keeps document events in order and leaves the lane to other viewers.
  let sent: Promise<unknown> = Promise.resolve()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The desktop receives the core's parsed browser.grab.watch parameters.
  const params = request.args[0] as Parameters<RuntimeBrowserCommands['browserGrabWatch']>[0]
  await commands.browserGrabWatch(
    params,
    (event) => {
      const message: GuestDocumentMessage = { id, event }
      sent = sent
        .then(() => control.call(BACKEND_BROWSER_VIEWER, message, closed, { idleExempt: true }))
        .catch(() => lifetime.abort())
    },
    closed
  )
  await sent
}
