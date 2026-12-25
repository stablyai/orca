import { randomBytes } from 'node:crypto'
import {
  getChromeExtensionOrigin,
  parseChromeExtensionUrl
} from '../../../../shared/browser/extensions/browser-extension-url'
import {
  BROWSER_EXTENSION_ACTIVE_TABS_EVENT,
  BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE
} from '../../../../shared/browser/extensions/browser-extension-channels'
import {
  BROWSER_EXTENSION_API_ACTIVE_TABS_URL,
  BROWSER_EXTENSION_API_CALL_URL,
  BROWSER_EXTENSION_API_EVENTS_URL,
  decodeBrowserExtensionWireJson,
  encodeBrowserExtensionWireJson
} from '../../../../shared/browser/extensions/browser-extension-worker-api'
import type { BrowserExtensionCaller } from './browser-extension-namespace-registry'
import {
  ensureWorkerContext,
  getHostSessionState,
  seedBrowserExtensionActiveTabIds,
  type HostSessionState,
  type WorkerContext
} from './browser-extension-contexts'
import {
  attachWorkerEventStream,
  detachWorkerEventStream,
  type WorkerEventStream
} from './browser-extension-worker-event-stream'
import { getBrowserExtensionContextSignal } from './browser-extension-context-lifetime'
import { handleBrowserExtensionApiRequest } from './browser-extension-api-request'

/**
 * Serves the worker shim's fetch calls on each extension session's `orca-extension-api:` handler.
 * The handler's session is the caller's session. Any page in the session can reach the scheme, so
 * Electron's browser-set initiator origin must name an extension loaded there, and the token,
 * readable only from that extension's own files, must match it.
 */

const tokenByExtensionId = new Map<string, string>()
const extensionIdByToken = new Map<string, string>()

/** Per app run; written into the extension's Orca-owned folder, where only it can read the file. */
export function getBrowserExtensionWorkerToken(extensionId: string): string {
  let token = tokenByExtensionId.get(extensionId)
  if (!token) {
    token = randomBytes(32).toString('hex')
    tokenByExtensionId.set(extensionId, token)
    extensionIdByToken.set(token, extensionId)
  }
  return token
}

function refuse(status: number): Response {
  return new Response(null, { status })
}

function startTask(worker: Electron.ServiceWorkerMain | null): Electron.StartTask | null {
  try {
    return worker && !worker.isDestroyed() ? worker.startTask() : null
  } catch {
    return null
  }
}

function openEventStream(
  sess: Electron.Session,
  state: HostSessionState,
  context: WorkerContext,
  headers: HeadersInit,
  subscribeActiveTabs: boolean
): Response {
  const encoder = new TextEncoder()
  let stream: WorkerEventStream | null = null
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const opened: WorkerEventStream = {
        activeTabsSubscribed: subscribeActiveTabs,
        send: (payload) =>
          controller.enqueue(encoder.encode(`${encodeBrowserExtensionWireJson(payload)}\n`)),
        close: () => {
          try {
            controller.close()
          } catch {
            // Already closed or cancelled by the worker stopping.
          }
        }
      }
      stream = opened
      attachWorkerEventStream(context, opened)
      if (subscribeActiveTabs) {
        const activeTabIds = seedBrowserExtensionActiveTabIds(sess, state)
        try {
          opened.send({
            namespace: BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
            event: BROWSER_EXTENSION_ACTIVE_TABS_EVENT,
            args: [activeTabIds]
          })
        } catch {
          detachWorkerEventStream(context, opened)
        }
      }
    },
    // Why: the worker stopping cancels its fetch, which is how main learns events must queue.
    cancel() {
      if (stream) {
        detachWorkerEventStream(context, stream)
      }
    }
  })
  return new Response(body, {
    headers: { ...headers, 'content-type': 'application/x-ndjson' }
  })
}

// Why: Chrome's limit for one extension message; a worker call carries no more.
const MAX_BODY_BYTES = 64 * 1024 * 1024

async function readBoundedText(request: Request): Promise<string | null> {
  if (!request.body) {
    return ''
  }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const read = await reader.read()
    if (read.done) {
      return Buffer.concat(chunks).toString('utf8')
    }
    size += read.value.byteLength
    if (size > MAX_BODY_BYTES) {
      await reader.cancel()
      return null
    }
    chunks.push(read.value)
  }
}

// Why before reading the body: a website's request must cost main nothing to refuse.
function initiatingExtension(sess: Electron.Session, request: Request): Electron.Extension | null {
  const origin =
    'initiatorOrigin' in request && typeof request.initiatorOrigin === 'string'
      ? parseChromeExtensionUrl(`${request.initiatorOrigin}/`)
      : null
  return origin ? sess.extensions.getExtension(origin.extensionId) : null
}

/** Worker calls main is still handling, per extension: an unload cuts them off mid-change. */
const callsInFlight = new WeakMap<HostSessionState, Map<string, number>>()

export function hasBrowserExtensionWorkerCallsInFlight(
  sess: Electron.Session,
  extensionId: string
): boolean {
  const state = getHostSessionState(sess)
  return (state ? callsInFlight.get(state)?.get(extensionId) : undefined) !== undefined
}

export async function handleBrowserExtensionWorkerRequest(
  sess: Electron.Session,
  state: HostSessionState,
  request: Request
): Promise<Response> {
  if (request.method !== 'POST') {
    return refuse(405)
  }
  const extension = initiatingExtension(sess, request)
  if (!extension) {
    return refuse(403)
  }
  const counts = callsInFlight.get(state) ?? new Map<string, number>()
  callsInFlight.set(state, counts)
  counts.set(extension.id, (counts.get(extension.id) ?? 0) + 1)
  try {
    return await handleExtensionWorkerRequest(sess, state, request, extension)
  } finally {
    const left = (counts.get(extension.id) ?? 1) - 1
    if (left > 0) {
      counts.set(extension.id, left)
    } else {
      counts.delete(extension.id)
    }
  }
}

async function handleExtensionWorkerRequest(
  sess: Electron.Session,
  state: HostSessionState,
  request: Request,
  extension: Electron.Extension
): Promise<Response> {
  const lifetime = getBrowserExtensionContextSignal(state, extension.id)
  const text = await readBoundedText(request)
  if (lifetime.aborted || getHostSessionState(sess) !== state) {
    return refuse(403)
  }
  if (text === null) {
    return refuse(413)
  }
  let body: unknown
  try {
    body = decodeBrowserExtensionWireJson(text)
  } catch {
    return refuse(400)
  }
  const token =
    body !== null && typeof body === 'object' && 'token' in body && typeof body.token === 'string'
      ? body.token
      : ''
  if (extensionIdByToken.get(token) !== extension.id) {
    return refuse(403)
  }
  const origin = getChromeExtensionOrigin(extension.id)
  const headers = { 'access-control-allow-origin': origin, 'cache-control': 'no-store' }
  const context = ensureWorkerContext(state, extension.id, `${origin}/`)
  const url = request.url.replace(/\/$/, '')
  if (url === BROWSER_EXTENSION_API_EVENTS_URL) {
    const subscribeActiveTabs =
      body !== null && typeof body === 'object' && 'activeTabs' in body && body.activeTabs === true
    return openEventStream(sess, state, context, headers, subscribeActiveTabs)
  }
  if (url === BROWSER_EXTENSION_API_ACTIVE_TABS_URL) {
    if (!context.stream) {
      return new Response(encodeBrowserExtensionWireJson(null), {
        headers: { ...headers, 'content-type': 'application/json' }
      })
    }
    context.stream.activeTabsSubscribed = true
    const activeTabIds = seedBrowserExtensionActiveTabIds(sess, state)
    return new Response(encodeBrowserExtensionWireJson(activeTabIds), {
      headers: { ...headers, 'content-type': 'application/json' }
    })
  }
  if (url !== BROWSER_EXTENSION_API_CALL_URL) {
    return refuse(404)
  }
  const caller: BrowserExtensionCaller = {
    extension,
    session: sess,
    browserProfileId: state.browserProfileId,
    fromWorker: true
  }
  // Why: keep the worker alive only while a call is open, not forever.
  const task = startTask(context.running)
  try {
    const rawRequest =
      body !== null && typeof body === 'object' && 'request' in body ? body.request : null
    const result = await handleBrowserExtensionApiRequest(caller, state, rawRequest, {
      kind: 'worker',
      context
    })
    return new Response(encodeBrowserExtensionWireJson(result), {
      headers: { ...headers, 'content-type': 'application/json' }
    })
  } finally {
    task?.end()
  }
}
