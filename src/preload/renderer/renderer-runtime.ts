import { ipcRenderer } from 'electron'
import { createBrowserClientPageRendererRequests } from './browser-pages/browser-client-page-renderer-requests'
import { createBrowserFindSubscriptions } from './browser-pages/browser-find-subscriptions'
import {
  prepareAndInvokeAppRestart,
  registerRendererRestartIpcRelays
} from './restart/renderer-restart-wiring'
import {
  createUpdaterQuitAbortRelay,
  renewRendererRestartCheckpoint,
  UnsavedDiffRestartError
} from '#shared/app-lifecycle/shutdown/renderer-restart-preparation'
import {
  formatShutdownCheckpointFailureReason,
  ORCA_NATIVE_UNLOAD_FAILED_EVENT,
  ORCA_RENDERER_UNLOAD_PREVENTED_EVENT,
  publishShutdownCheckpointFailureReason
} from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  ORCA_APP_RESTART_ABORTED_EVENT,
  ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT
} from '#shared/updater/updater-renderer-events'
export async function awaitBeforeUnloadCheckpoint(): Promise<void> {
  const result: {
    ok?: unknown
    closingAfterBackendLoss?: boolean
  } = await ipcRenderer.invoke('app:await-before-unload-checkpoint')
  if (result?.closingAfterBackendLoss) {
    console.error('[app] Session snapshot could not be saved after backend exit; closing anyway')
    return
  }
  if (result?.ok !== true) {
    throw new Error('Failed to persist renderer state before unload.')
  }
}

export const startupDiagnosticsEnabled = process.env.ORCA_STARTUP_DIAGNOSTICS === '1'

export function getLinuxDisplayServer(): 'wayland' | 'x11' | null {
  if (process.platform !== 'linux') {
    return null
  }
  if (
    process.env.WAYLAND_DISPLAY ||
    process.env.XDG_SESSION_TYPE?.toLowerCase() === 'wayland' ||
    process.env.ELECTRON_OZONE_PLATFORM_HINT?.toLowerCase() === 'wayland'
  ) {
    return 'wayland'
  }
  return process.env.DISPLAY ? 'x11' : null
}

export const browserFindSubscriptions = createBrowserFindSubscriptions()
export const browserClientPageRendererRequests = createBrowserClientPageRendererRequests({
  ipc: ipcRenderer,
  isTopFrame: () => window.top === window
})
let browserFindListenerInstalled = false

export function installBrowserFindListener(): void {
  if (browserFindListenerInstalled) {
    return
  }
  ipcRenderer.on('ui:findInBrowserPage', (_event, source: unknown) => {
    browserFindSubscriptions.dispatch(source)
  })
  browserFindListenerInstalled = true
}

export const updaterQuitAbortRelay = createUpdaterQuitAbortRelay(
  window,
  ORCA_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT
)

registerRendererRestartIpcRelays(ipcRenderer, window, updaterQuitAbortRelay)

/** Main runs the checkpoint through app:prepare-native-unload, which reports its own failure. */
export async function invokeRendererRequestedReload(): Promise<void> {
  await ipcRenderer.invoke('app:reload')
}

/** `save` resolves false to keep the document. */
const automaticUnloadSaves = new Set<() => Promise<boolean>>()

export function onAutomaticUnload(save: () => Promise<boolean>): () => void {
  automaticUnloadSaves.add(save)
  return () => {
    automaticUnloadSaves.delete(save)
  }
}

async function saveBeforeAutomaticUnload(): Promise<void> {
  const saved = await Promise.all(Array.from(automaticUnloadSaves, (save) => save()))
  if (saved.includes(false)) {
    throw new Error('An unsaved draft needs an answer before this window can unload.')
  }
}

const nativeUnloadRequests = new Set<string>()
let preparedNativeUnload: string | undefined
let updateInputHold: { requestId: string; release: () => void } | undefined

function holdUpdateInput(requestId: string): void {
  const body = document.body
  if (body) {
    const previous = body.inert
    body.inert = true
    updateInputHold = {
      requestId,
      release: () => {
        body.inert = previous
      }
    }
  }
}

const TYPING_EVENTS = ['keydown', 'keypress', 'beforeinput', 'paste', 'cut', 'drop'] as const

/** Unlike `inert`, leaves the focus alone: fields that save on blur would save half-typed text. */
function holdTyping(requestId: string): void {
  const drop = (event: Event): void => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  TYPING_EVENTS.forEach((type) => window.addEventListener(type, drop, true))
  updateInputHold = {
    requestId,
    release: () => TYPING_EVENTS.forEach((type) => window.removeEventListener(type, drop, true))
  }
}

function releaseUpdateInput(requestId: string): void {
  if (updateInputHold?.requestId === requestId) {
    updateInputHold.release()
    updateInputHold = undefined
  }
}

// A vetoed unload keeps this document, so it must accept input again.
window.addEventListener(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT, () => {
  if (updateInputHold) {
    releaseUpdateInput(updateInputHold.requestId)
  }
})

// Main asks before menu, shortcut, DevTools and in-app reloads; prepare exactly like the renderer's own restart.
ipcRenderer.on('app:prepare-native-unload', (_event, requestId: unknown, purpose: unknown) => {
  if (typeof requestId !== 'string') {
    return
  }
  // Acknowledge before preparing so main can tell a frozen renderer from a slow save.
  ipcRenderer.send('app:native-unload-received', requestId)
  if (purpose === 'renewal') {
    holdTyping(requestId)
    void renewRendererRestartCheckpoint(window, awaitBeforeUnloadCheckpoint).then(() => {
      ipcRenderer.send('app:native-unload-prepared', { requestId, ok: true })
    })
    return
  }
  const automatic = purpose === 'update' || purpose === 'recovery'
  if (automatic) {
    if (
      !window.dispatchEvent(new Event(ORCA_AUTOMATIC_UPDATE_PREPARE_EVENT, { cancelable: true }))
    ) {
      ipcRenderer.send('app:native-unload-prepared', { requestId, ok: false })
      return
    }
    // Keep local input from creating state after the final checkpoint.
    holdUpdateInput(requestId)
  }
  nativeUnloadRequests.add(requestId)
  const prepare = async (): Promise<void> => {
    if (automatic) {
      // Before the restart-started event, after which these saves are skipped.
      await saveBeforeAutomaticUnload()
      if (!nativeUnloadRequests.has(requestId)) {
        return
      }
    }
    await prepareAndInvokeAppRestart(
      window,
      async () => {
        if (nativeUnloadRequests.delete(requestId)) {
          preparedNativeUnload = requestId
          ipcRenderer.send('app:native-unload-prepared', { requestId, ok: true })
        }
      },
      awaitBeforeUnloadCheckpoint,
      undefined,
      () => !nativeUnloadRequests.has(requestId),
      purpose === 'recovery'
    )
  }
  void prepare().catch((error: unknown) => {
    releaseUpdateInput(requestId)
    if (!nativeUnloadRequests.delete(requestId)) {
      return
    }
    // Preparation consumed the staging reason; republish so the toast names why the reload stopped.
    if (!automatic && !(error instanceof UnsavedDiffRestartError)) {
      publishShutdownCheckpointFailureReason(formatShutdownCheckpointFailureReason(error))
      window.dispatchEvent(new Event(ORCA_NATIVE_UNLOAD_FAILED_EVENT))
    }
    ipcRenderer.send('app:native-unload-prepared', { requestId, ok: false })
  })
})

// Main gave up waiting or replaced the reload with a close; restore the ordinary unload guards.
ipcRenderer.on('app:native-unload-canceled', (_event, requestId: unknown) => {
  if (typeof requestId !== 'string') {
    return
  }
  releaseUpdateInput(requestId)
  const pending = nativeUnloadRequests.delete(requestId)
  if (pending || preparedNativeUnload === requestId) {
    preparedNativeUnload = undefined
    window.dispatchEvent(new Event(ORCA_APP_RESTART_ABORTED_EVENT))
  }
})
