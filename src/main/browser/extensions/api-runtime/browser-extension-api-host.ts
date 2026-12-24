import { ipcMain } from 'electron'
import {
  BROWSER_EXTENSION_ACTIVE_TABS_CHANNEL,
  BROWSER_EXTENSION_ACTIVE_TABS_EVENT,
  BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
  BROWSER_EXTENSION_INVOKE_CHANNEL,
  type BrowserExtensionInvokeResult
} from '../../../../shared/browser/extensions/browser-extension-channels'
import {
  getChromeExtensionOrigin,
  parseChromeExtensionUrl
} from '../../../../shared/browser/extensions/browser-extension-url'
import { BROWSER_EXTENSION_API_SCHEME } from '../../../../shared/browser/extensions/browser-extension-worker-api'
import type { BrowserExtensionCaller } from './browser-extension-namespace-registry'
import { detachWorkerEventStream } from './browser-extension-worker-event-stream'
import {
  dispatchBrowserExtensionEvent,
  dispatchToWorkerWhenListening,
  ensureHostSessionState,
  ensureWorkerContext,
  forgetExtensionContexts,
  forgetHostSession,
  getHostSessionState,
  seedBrowserExtensionActiveTabIds,
  setFrameListening,
  type HostSessionState,
  type WorkerContext
} from './browser-extension-contexts'
import {
  eventKey,
  type BrowserExtensionEventArgs,
  type BrowserExtensionEventTarget
} from './browser-extension-event-dispatch'
import { handleBrowserExtensionApiRequest } from './browser-extension-api-request'
import { handleBrowserExtensionWorkerRequest } from './browser-extension-worker-api-host'

function resolveFrameCaller(event: Pick<Electron.IpcMainInvokeEvent, 'sender' | 'senderFrame'>): {
  caller: BrowserExtensionCaller
  state: HostSessionState
  frame: Electron.WebFrameMain
} | null {
  const frame = event.senderFrame
  if (!frame || frame.isDestroyed()) {
    return null
  }
  const parsed = parseChromeExtensionUrl(frame.url)
  // Why origin, not URL: a manifest sandbox page keeps its extension URL but has an opaque origin.
  if (!parsed || frame.origin !== getChromeExtensionOrigin(parsed.extensionId)) {
    return null
  }
  const sess = event.sender.session
  const state = getHostSessionState(sess)
  const extension = state ? sess.extensions.getExtension(parsed.extensionId) : null
  if (!extension || !state) {
    return null
  }
  return {
    caller: {
      extension,
      session: sess,
      browserProfileId: state.browserProfileId,
      webContents: event.sender,
      frame
    },
    state,
    frame
  }
}

/** Installs the frame-side handler once; workers call through each session's protocol handler. */
export function installBrowserExtensionApiHost(): void {
  ipcMain.removeHandler(BROWSER_EXTENSION_INVOKE_CHANNEL)
  ipcMain.handle(
    BROWSER_EXTENSION_INVOKE_CHANNEL,
    async (event, request: unknown, userGesture?: unknown) => {
      const resolved = resolveFrameCaller(event)
      if (!resolved) {
        return {
          ok: false,
          error: 'Not an extension context'
        } satisfies BrowserExtensionInvokeResult
      }
      const { caller, state, frame } = resolved
      caller.userGesture = userGesture === true
      return handleBrowserExtensionApiRequest(caller, state, request, {
        kind: 'frame',
        webContents: event.sender,
        frame
      })
    }
  )
  ipcMain.removeHandler(BROWSER_EXTENSION_ACTIVE_TABS_CHANNEL)
  ipcMain.handle(BROWSER_EXTENSION_ACTIVE_TABS_CHANNEL, (event) => {
    const resolved = resolveFrameCaller(event)
    if (!resolved) {
      return null
    }
    const { caller, state, frame } = resolved
    const key = eventKey(
      BROWSER_EXTENSION_ACTIVE_TABS_NAMESPACE,
      BROWSER_EXTENSION_ACTIVE_TABS_EVENT
    )
    setFrameListening(state, caller.extension.id, event.sender, frame, key, true)
    return seedBrowserExtensionActiveTabIds(caller.session, state)
  })
}

/** Tracks the running worker so calls and events can extend its lifetime with startTask(). */
function attachWorker(
  sess: Electron.Session,
  state: HostSessionState,
  worker: Electron.ServiceWorkerMain
): void {
  const parsed = parseChromeExtensionUrl(worker.scope)
  if (!parsed || !sess.extensions.getExtension(parsed.extensionId)) {
    return
  }
  ensureWorkerContext(state, parsed.extensionId, worker.scope).running = worker
}

function startWorker(sess: Electron.Session, context: WorkerContext): void {
  const state = getHostSessionState(sess)
  if (!state || context.starting) {
    return
  }
  context.starting = true
  sess.serviceWorkers
    .startWorkerForScope(context.scope)
    .then((worker) => attachWorker(sess, state, worker))
    .catch((error: unknown) => {
      console.warn('[browser-extensions] Could not start extension worker:', error)
    })
    .finally(() => {
      context.starting = false
    })
}

// Why sweep: an extension's worker can start before the status listener exists.
function sweepRunningWorkers(sess: Electron.Session, state: HostSessionState): void {
  for (const versionId of Object.keys(sess.serviceWorkers.getAllRunning())) {
    const worker = sess.serviceWorkers.getWorkerFromVersionID(Number(versionId))
    if (worker) {
      attachWorker(sess, state, worker)
    }
  }
}

const listenedSessions = new WeakSet<Electron.Session>()

// Why once per session, reading state at event time: the session outlives its host state when
// extensions are switched off and on, and a second set of listeners would act twice.
function listenToSession(sess: Electron.Session): void {
  if (listenedSessions.has(sess)) {
    return
  }
  listenedSessions.add(sess)
  sess.serviceWorkers.on('running-status-changed', ({ versionId, runningStatus }) => {
    const state = getHostSessionState(sess)
    if (!state) {
      return
    }
    if (runningStatus === 'starting' || runningStatus === 'running') {
      const worker = sess.serviceWorkers.getWorkerFromVersionID(versionId)
      if (worker) {
        attachWorker(sess, state, worker)
      }
    } else if (runningStatus === 'stopped') {
      // Why: a stopped worker drops sends; clearing it makes the next event restart and queue.
      for (const context of state.workers.values()) {
        const running = context.running
        if (running && (running.isDestroyed() || running.versionId === versionId)) {
          context.running = null
          detachWorkerEventStream(context)
        }
      }
    }
  })
  sess.extensions.on('extension-ready', () => {
    const state = getHostSessionState(sess)
    if (state) {
      sweepRunningWorkers(sess, state)
    }
  })
  sess.extensions.on('extension-unloaded', (_event, extension) =>
    forgetExtensionContexts(sess, extension.id)
  )
}

/** Keeps a running worker alive until released, for work Chrome counts as activity. */
export function holdBrowserExtensionWorker(
  sess: Electron.Session,
  extensionId: string
): () => void {
  const running = getHostSessionState(sess)?.workers.get(extensionId)?.running
  let task: Electron.StartTask | null = null
  try {
    task = running && !running.isDestroyed() ? running.startTask() : null
  } catch {
    // A stopping worker cannot take a task.
  }
  return () => task?.end()
}

/** Called by the session loader whenever a local browser-profile session starts running extensions. */
export function attachBrowserExtensionApiHostToSession(
  sess: Electron.Session,
  browserProfileId: string
): void {
  if (getHostSessionState(sess)) {
    return
  }
  const state = ensureHostSessionState(sess, browserProfileId)
  listenToSession(sess)
  sess.protocol.handle(BROWSER_EXTENSION_API_SCHEME, (request) =>
    getHostSessionState(sess) === state
      ? handleBrowserExtensionWorkerRequest(sess, state, request)
      : Promise.resolve(new Response(null, { status: 403 }))
  )
  sweepRunningWorkers(sess, state)
}

export function forgetBrowserExtensionContexts(sess: Electron.Session): void {
  forgetHostSession(sess)
  // Why: profile delete forgets this host twice, and Electron throws if the scheme is already gone.
  if (sess.protocol.isProtocolHandled(BROWSER_EXTENSION_API_SCHEME)) {
    sess.protocol.unhandle(BROWSER_EXTENSION_API_SCHEME)
  }
}

export function getBrowserExtensionProfileIdForSession(sess: Electron.Session): string | null {
  return getHostSessionState(sess)?.browserProfileId ?? null
}

/**
 * The one way to raise an extension event. Delivery goes only to contexts that listen for it;
 * a stopped worker that listens is started and gets the event once it re-registers.
 * `matchesFilter` skips contexts none of whose listener filters match (webRequest).
 */
export function emitBrowserExtensionEvent(
  target: BrowserExtensionEventTarget,
  namespace: string,
  event: string,
  args: BrowserExtensionEventArgs,
  matchesFilter?: (filter: unknown) => boolean
): void {
  dispatchBrowserExtensionEvent(target, namespace, event, args, startWorker, matchesFilter)
}

/** Raises an event the worker hears once its top-level listener registers; unheard ones expire. */
export function emitBrowserExtensionWorkerStartEvent(
  sess: Electron.Session,
  extensionId: string,
  namespace: string,
  event: string,
  args: unknown[]
): void {
  dispatchToWorkerWhenListening(sess, extensionId, namespace, event, args, startWorker)
}
