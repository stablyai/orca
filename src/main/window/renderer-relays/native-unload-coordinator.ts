import { randomUUID } from 'node:crypto'
import { ipcMain, type BrowserWindow, type WebContents } from 'electron'
import {
  QUIT_RENDERER_ACK_TIMEOUT_MS,
  WILL_QUIT_TEARDOWN_DEADLINE_MS
} from '#shared/app-lifecycle/shutdown/quit-teardown-deadline'

type BeforeReload = (options: { webContentsId: number; ignoreCache: boolean }) => void
/** saved: durable; failed: renderer refused (cancel); unreachable: reload as before; superseded: document already gone. */
type PrepareOutcome = 'saved' | 'failed' | 'unreachable' | 'superseded'
type NativeUnload = {
  prepare(purpose?: 'update' | 'renewal' | 'recovery'): Promise<PrepareOutcome>
  /** Tells the last prepared document that main will not reload it after all. */
  cancelPrepared(): void
  beforeReload?: BeforeReload
}

// Quit's frozen-renderer bound plus the checkpoint flush deadline, so a live renderer still gets main's durable verdict.
const NATIVE_UNLOAD_PREPARE_DEADLINE_MS =
  QUIT_RENDERER_ACK_TIMEOUT_MS + WILL_QUIT_TEARDOWN_DEADLINE_MS

type ReloadOptions = {
  ignoreCache: boolean
  requireSaved: boolean
  canReload?: () => boolean
  replacedByClose?: boolean
}
const reloads = new WeakMap<WebContents, { options: ReloadOptions; promise: Promise<boolean> }>()
const coordinators = new WeakMap<WebContents, NativeUnload>()
const updatesInFlight = new WeakMap<WebContents, Promise<void>>()
// Value is whether the close is part of a quit.
const closesInFlight = new WeakMap<WebContents, boolean>()

/** Main marks a close request until the renderer confirms or cancels it, or dies. A quit is never downgraded. */
export function setWindowCloseInFlight(
  contents: WebContents,
  close: { quitting: boolean } | null
): void {
  if (close) {
    closesInFlight.set(contents, close.quitting || closesInFlight.get(contents) === true)
  } else {
    closesInFlight.delete(contents)
  }
}

/** Undefined when no close is tracked; otherwise whether it is part of a quit. */
export function getWindowCloseInFlight(contents: WebContents): { quitting: boolean } | undefined {
  const quitting = closesInFlight.get(contents)
  return quitting === undefined ? undefined : { quitting }
}

function cancelPreparedUnload(frame: Electron.WebFrameMain, requestId: string): void {
  try {
    // Restores the renderer's ordinary unload guards, which its reload preparation suspended.
    frame.send('app:native-unload-canceled', requestId)
  } catch {
    // Frame already gone; nothing left to restore.
  }
}

/** Native reloads join the document's durable checkpoint, like the renderer's own restart/reload. */
export function installNativeUnloadCoordinator(
  window: BrowserWindow,
  beforeReload?: BeforeReload
): void {
  const contents = window.webContents
  let pending: Promise<PrepareOutcome> | undefined
  let settlePending: ((outcome: PrepareOutcome) => void) | undefined
  let lastRequest: { frame: Electron.WebFrameMain; requestId: string } | undefined
  const coordinator: NativeUnload = {
    beforeReload,
    cancelPrepared() {
      if (lastRequest) {
        cancelPreparedUnload(lastRequest.frame, lastRequest.requestId)
      }
    },
    prepare(purpose) {
      if (pending) {
        return pending
      }
      if (contents.isDestroyed() || contents.isCrashed()) {
        return Promise.resolve('unreachable')
      }
      const frame = contents.mainFrame
      const requestId = randomUUID()
      lastRequest = { frame, requestId }
      pending = new Promise<PrepareOutcome>((resolve) => {
        const isOwnReply = (event: Electron.IpcMainEvent, replyId: unknown): boolean =>
          event.sender === contents &&
          event.senderFrame === frame &&
          contents.mainFrame === frame &&
          replyId === requestId
        const onReceived = (event: Electron.IpcMainEvent, replyId: unknown): void => {
          if (isOwnReply(event, replyId)) {
            clearTimeout(receiptDeadline)
          }
        }
        const onReply = (
          event: Electron.IpcMainEvent,
          reply: { requestId?: unknown; ok?: unknown }
        ): void => {
          if (isOwnReply(event, reply?.requestId)) {
            settle(reply.ok === true ? 'saved' : 'failed')
          }
        }
        const giveUp = (reason: string): void => {
          console.warn(`[window] Renderer ${reason}${purpose ? '' : '; reloading anyway'}`)
          // A slow renderer gets its ordinary unload guards back before the reload's beforeunload.
          cancelPreparedUnload(frame, requestId)
          settle('unreachable')
        }
        // A frozen renderer never acknowledges, so Force Reload stays its escape within quit's frozen-renderer bound.
        const receiptDeadline = setTimeout(
          () => giveUp('did not acknowledge its reload checkpoint'),
          QUIT_RENDERER_ACK_TIMEOUT_MS
        )
        const deadline = setTimeout(
          () => giveUp('did not finish its reload checkpoint'),
          NATIVE_UNLOAD_PREPARE_DEADLINE_MS
        )
        const settle = (outcome: PrepareOutcome): void => {
          clearTimeout(receiptDeadline)
          clearTimeout(deadline)
          ipcMain.removeListener('app:native-unload-received', onReceived)
          ipcMain.removeListener('app:native-unload-prepared', onReply)
          settlePending = undefined
          pending = undefined
          resolve(outcome)
        }
        settlePending = settle
        ipcMain.on('app:native-unload-received', onReceived)
        ipcMain.on('app:native-unload-prepared', onReply)
      })
      const prepared = pending
      // Sent after `pending` is assigned so a throwing send clears it instead of caching 'unreachable'.
      try {
        if (purpose) {
          frame.send('app:prepare-native-unload', requestId, purpose)
        } else {
          frame.send('app:prepare-native-unload', requestId)
        }
      } catch {
        settlePending?.('unreachable')
      }
      return prepared
    }
  }
  coordinators.set(contents, coordinator)
  contents.on('render-process-gone', () => settlePending?.('unreachable'))
  contents.on('did-frame-navigate', (_event, _url, _code, _status, isMainFrame) => {
    if (isMainFrame) {
      settlePending?.('superseded')
      // The new document cannot answer an ordinary close; a quit stays tracked so a crash still ends it.
      if (closesInFlight.get(contents) === false) {
        closesInFlight.delete(contents)
      }
    }
  })
  // Electron's own listener here reloads directly; replace it so DevTools reload joins the same checkpoint.
  contents.removeAllListeners('devtools-reload-page')
  contents.on('devtools-reload-page', () => {
    void reloadWithRendererCheckpoint(contents).catch(() => {})
  })
  window.on('closed', () => {
    settlePending?.('superseded')
    coordinators.delete(contents)
  })
}

/** A background update requires the current document's durable checkpoint; a renewal repeats one that has aged. */
export async function prepareRendererForUpdate(
  contents: WebContents,
  purpose: 'update' | 'renewal' = 'update'
): Promise<(() => void) | null> {
  const coordinator = coordinators.get(contents)
  if (
    !coordinator ||
    reloads.has(contents) ||
    closesInFlight.has(contents) ||
    updatesInFlight.has(contents)
  ) {
    return null
  }
  const preparation = Promise.withResolvers<void>()
  updatesInFlight.set(contents, preparation.promise)
  contents.once('destroyed', preparation.resolve)
  const outcome = await coordinator.prepare(purpose)
  // Close waits only for the checkpoint: the install that follows closes this window itself.
  preparation.resolve()
  contents.removeListener('destroyed', preparation.resolve)
  if (outcome !== 'saved') {
    updatesInFlight.delete(contents)
    return null
  }
  return () => {
    coordinator.cancelPrepared()
    updatesInFlight.delete(contents)
  }
}

/** For a restart the user asked for: null means the window could not save its state and has to ask. */
export function prepareWindowForRestart(window: BrowserWindow): Promise<(() => void) | null> {
  // Second windows have no coordinator until they need one.
  if (!coordinators.has(window.webContents)) {
    installNativeUnloadCoordinator(window)
  }
  return prepareRendererForUpdate(window.webContents)
}

export async function reloadWithRendererCheckpoint(
  contents: WebContents,
  ignoreCache = false,
  beforeReload?: BeforeReload
): Promise<void> {
  await scheduleRendererReload(contents, { ignoreCache, requireSaved: false }, beforeReload)
}

/** Automatic recovery must never discard a live document without its durable checkpoint. */
export async function recoverInputWithRendererCheckpoint(
  contents: WebContents,
  canReload: () => boolean
): Promise<boolean> {
  if (reloads.has(contents)) {
    return false
  }
  return scheduleRendererReload(contents, { ignoreCache: false, requireSaved: true, canReload })
}

async function scheduleRendererReload(
  contents: WebContents,
  options: ReloadOptions,
  beforeReload?: BeforeReload
): Promise<boolean> {
  // A reload would discard the quit close the renderer is still answering, silently dropping the quit.
  if (closesInFlight.get(contents) === true || updatesInFlight.has(contents)) {
    return false
  }
  const existing = reloads.get(contents)
  if (existing) {
    existing.options.ignoreCache ||= options.ignoreCache
    // An explicit Reload keeps its escape hatch even when it joins automatic recovery.
    if (!options.requireSaved) {
      existing.options.requireSaved = false
      existing.options.canReload = undefined
    }
    return existing.promise
  }
  const coordinator = coordinators.get(contents)
  const reload = (async () => {
    const outcome =
      (await coordinator?.prepare(options.requireSaved ? 'recovery' : undefined)) ?? 'unreachable'
    if (options.requireSaved && outcome !== 'saved') {
      coordinator?.cancelPrepared()
      return false
    }
    if (outcome === 'failed') {
      throw new Error('Renderer reload was canceled because its state could not be saved.')
    }
    if (outcome === 'superseded' || contents.isDestroyed()) {
      return false
    }
    if (options.replacedByClose || options.canReload?.() === false) {
      coordinator?.cancelPrepared()
      return false
    }
    ;(beforeReload ?? coordinator?.beforeReload)?.({
      webContentsId: contents.id,
      ignoreCache: options.ignoreCache
    })
    if (options.ignoreCache) {
      contents.reloadIgnoringCache()
    } else {
      contents.reload()
    }
    return true
  })()
    .catch((error: unknown) => {
      // The document stays, so give its input and unload guards back.
      coordinator?.cancelPrepared()
      throw error
    })
    .finally(() => reloads.delete(contents))
  reloads.set(contents, { options, promise: reload })
  return reload
}

/** Close waits for an update's renderer checkpoint or takes over an in-flight reload. */
export function settleRendererPreparationBeforeClose(
  contents: WebContents
): Promise<void> | undefined {
  const update = updatesInFlight.get(contents)
  if (update) {
    return update
  }
  const pending = reloads.get(contents)
  if (!pending) {
    return undefined
  }
  pending.options.replacedByClose = true
  return pending.promise.then(
    () => {},
    () => {}
  )
}
