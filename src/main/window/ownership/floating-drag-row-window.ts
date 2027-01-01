import {
  ipcMain,
  powerMonitor,
  screen,
  type BrowserWindow,
  type Display,
  type HandlerDetails,
  type IpcMainEvent,
  type Point,
  type Rectangle,
  type WebContents,
  type WindowOpenHandlerResponse
} from 'electron'
import { z } from 'zod'
import {
  dragOfFloatingRowFrame,
  FLOATING_DRAG_ROW_PLATFORMS,
  floatingRowBounds,
  OWNERSHIP_FLOATING_ROW_CHANNEL,
  OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL,
  type FloatingRowNotice,
  type FloatingRowOutcome,
  type FloatingRowMessage,
  type FloatingRowPlacement
} from '#shared/window-ownership/floating-drag-row-contract'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { markHiddenHelperContents } from '../../browser/hidden-helper-window'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { windowOfSender } from '../app-window-registry'
import { createListenerSet } from '#shared/collections/listener-set'

const PING_INTERVAL_MS = 1000
const SILENCE_LIMIT_MS = 3500

const messageSchema = lazyZodSchema((): z.ZodType<FloatingRowMessage> => {
  const side = z.number().min(1).max(4096)
  const drag = z.number()
  return z.discriminatedUnion('type', [
    z.object({
      type: z.literal('place'),
      drag,
      pointer: z.object({ x: z.number(), y: z.number() }),
      grabX: z.number(),
      grabY: z.number(),
      width: side,
      height: side,
      released: z.boolean()
    }),
    z.object({ type: z.literal('hide'), drag }),
    z.object({ type: z.literal('alive'), drag })
  ])
})

type FloatingRow = {
  readonly window: BrowserWindow
  readonly drag: number
  readonly source: WebContents
  /** Kept because a destroyed page can no longer be asked for its id. */
  readonly sourceId: number
  readonly detach: () => void
  shown: boolean
  outcome: FloatingRowOutcome
  heardAt: number
  heartbeat?: ReturnType<typeof setInterval>
}

// One pointer, so at most one floating row across every window.
let row: FloatingRow | null = null
const shownListeners = createListenerSet()

/** A drag picture may fail; Orca may not. Every way into this file runs in here, because an error would quit the app. */
function safely<T>(step: string, action: () => T): T | undefined {
  try {
    return action()
  } catch (error) {
    console.error(`[floating-row] ${step} failed; using the outline instead:`, error)
    closeRow()
    return undefined
  }
}

function send({ source, drag }: FloatingRow, notice: FloatingRowNotice): void {
  if (!source.isDestroyed()) {
    source.send(OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL, { ...notice, drag })
  }
}

function setShown(current: FloatingRow, shown: boolean): void {
  if (current.shown === shown) {
    return
  }
  current.shown = shown
  clearInterval(current.heartbeat)
  if (shown) {
    current.heardAt = Date.now()
    current.heartbeat = setInterval(() => safely('page check', checkPage), PING_INTERVAL_MS)
  }
  shownListeners.notify()
}

/** Main keeps the time: a covered page's own timers are slowed, but it still answers a message. */
function checkPage(): void {
  if (!row) {
    return
  }
  if (Date.now() - row.heardAt > SILENCE_LIMIT_MS) {
    closeRow()
  } else {
    send(row, { type: 'ping' })
  }
}

function closeRow(): void {
  const current = row
  row = null
  if (!current) {
    return
  }
  // Each step alone: a failure in one must not leave the window on screen.
  safely('detaching', current.detach)
  safely('closing', () => {
    if (!current.window.isDestroyed()) {
      current.window.destroy()
    }
  })
  safely('telling the page', () => send(current, { type: 'closed' }))
  safely('restoring the outline', () => setShown(current, false))
}

export const floatingDragRowSupported = (): boolean =>
  FLOATING_DRAG_ROW_PLATFORMS.includes(process.platform)

/** Allows only the page's own blank row window; null leaves the caller's policy in charge. */
export function floatingDragRowOpenResponse(
  opener: WebContents,
  details: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>
): WindowOpenHandlerResponse | null {
  if (
    details.url !== 'about:blank' ||
    dragOfFloatingRowFrame(details.frameName) === null ||
    details.features !== '' ||
    !floatingDragRowSupported()
  ) {
    return null
  }
  return safely('opening', () => openResponse(opener)) ?? null
}

function openResponse(opener: WebContents): WindowOpenHandlerResponse | null {
  const source = windowOfSender(opener)
  if (source?.trust !== 'full') {
    return null
  }
  // Starting on the opener's monitor lets the row paint at that monitor's scale before it is shown.
  const { x, y } = source.window.getBounds()
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      x,
      y,
      title: '',
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      focusable: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      // Without this macOS pushes the window below the menu bar.
      enableLargerThanScreen: true,
      // A panel already joins every space; setVisibleOnAllWorkspaces would also hide Orca's Dock icon.
      type: 'panel',
      hiddenInMissionControl: true,
      webPreferences: { preload: undefined, webviewTag: false, zoomMode: 'isolated' }
    }
  }
}

export function adoptFloatingDragRow(
  source: WebContents,
  window: BrowserWindow,
  frameName: string
): void {
  // Closing "the previous row" must never close the one being adopted.
  if (row?.window === window) {
    return
  }
  closeRow()
  if (window.isDestroyed() || source.isDestroyed()) {
    console.warn('[floating-row] the row window was gone before it could be used')
    safely('closing', () => window.destroy())
    return
  }
  const onGone = (): void => closeRow()
  const onSourceNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      closeRow()
    }
  }
  // Owned before it is set up, so a failure on the way still closes it.
  row = {
    window,
    drag: dragOfFloatingRowFrame(frameName) ?? -1,
    source,
    sourceId: source.id,
    shown: false,
    outcome: 'moves',
    heardAt: Date.now(),
    detach: () => {
      source.off('did-start-navigation', onSourceNavigation)
      source.off('render-process-gone', onGone)
      source.off('destroyed', onGone)
      window.off('closed', onGone)
      powerMonitor.off('suspend', onGone)
      powerMonitor.off('lock-screen', onGone)
      screen.off('display-added', onGone)
      screen.off('display-removed', onGone)
    }
  }
  safely('setting up', () => {
    source.on('did-start-navigation', onSourceNavigation)
    source.once('render-process-gone', onGone)
    source.once('destroyed', onGone)
    window.once('closed', onGone)
    // The release can be lost in any of these, and nothing else would take the row off the screen.
    powerMonitor.on('suspend', onGone)
    powerMonitor.on('lock-screen', onGone)
    screen.on('display-added', onGone)
    screen.on('display-removed', onGone)
    const contents = window.webContents
    markHiddenHelperContents(contents)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', (event) => event.preventDefault())
    contents.setZoomFactor(source.getZoomFactor())
    window.setIgnoreMouseEvents(true)
    window.setAlwaysOnTop(true, 'pop-up-menu')
  })
}

/** Windows would place a row across monitors of different scales at one scale and draw it at the other, so it waits at the edge. */
function keepOffOtherScales(
  wanted: Rectangle,
  { bounds: here, scaleFactor }: Display,
  enlarged = 1
): Rectangle {
  const width = Math.ceil(wanted.width * enlarged)
  const height = Math.ceil(wanted.height * enlarged)
  let { x, y } = wanted
  for (const { bounds: other, scaleFactor: otherScale } of screen.getAllDisplays()) {
    if (otherScale === scaleFactor) {
      continue
    }
    // Merely touching the other monitor already counts as being on it.
    if (other.x >= here.x + here.width) {
      x = Math.min(x, here.x + here.width - width - 1)
    } else if (other.x + other.width <= here.x) {
      x = Math.max(x, here.x + 1)
    }
    if (other.y >= here.y + here.height) {
      y = Math.min(y, here.y + here.height - height - 1)
    } else if (other.y + other.height <= here.y) {
      y = Math.max(y, here.y + 1)
    }
  }
  return { ...wanted, x, y }
}

function placeOnWindows(window: BrowserWindow, wanted: Rectangle, pointer: Point): void {
  const display = screen.getDisplayNearestPoint(pointer)
  const enlarged = screen.getDisplayMatching(window.getBounds()).scaleFactor / display.scaleFactor
  if (enlarged > 1) {
    // The window keeps its old scale, and so its larger size, until most of it is on the new monitor.
    window.setBounds(keepOffOtherScales(wanted, display, enlarged))
  }
  window.setBounds(keepOffOtherScales(wanted, display))
}

function placeRow(current: FloatingRow, placement: FloatingRowPlacement): void {
  // Main's reading is right on every monitor; page coordinates are not when scaling is mixed.
  const pointer =
    placement.released || isBackgroundLaunch() ? placement.pointer : screen.getCursorScreenPoint()
  const bounds = floatingRowBounds(pointer, placement, current.source.getZoomFactor())
  if (process.platform === 'win32') {
    placeOnWindows(current.window, bounds, pointer)
  } else {
    current.window.setBounds(bounds)
  }
  if (current.shown) {
    return
  }
  if (!isBackgroundLaunch()) {
    current.window.showInactive()
  }
  setShown(current, true)
  send(current, { type: 'shown' })
}

export type FloatingDragRowView = {
  isShownFor: (sourceWebContentsId: number) => boolean
  setOutcome: (sourceWebContentsId: number, outcome: FloatingRowOutcome) => void
  onShownChanged: (listener: () => void) => () => void
}

const view: FloatingDragRowView = {
  isShownFor: (id) => row?.shown === true && row.sourceId === id,
  setOutcome: (id, outcome) => {
    safely('changing the outcome', () => {
      if (row?.sourceId === id && row.outcome !== outcome) {
        row.outcome = outcome
        send(row, { type: 'outcome', outcome })
      }
    })
  },
  onShownChanged: shownListeners.subscribe
}

function receive(event: IpcMainEvent, raw: unknown): void {
  if (!row || row.source !== event.sender || row.window.isDestroyed()) {
    return
  }
  const message = messageSchema.parse(raw)
  if (message.drag !== row.drag) {
    return
  }
  row.heardAt = Date.now()
  if (message.type === 'place') {
    placeRow(row, message)
  } else if (message.type === 'hide') {
    row.window.hide()
    setShown(row, false)
  }
}

/** Null where the row is off: then nothing is registered at all. */
export function installFloatingDragRow(): {
  view: FloatingDragRowView
  dispose: () => void
} | null {
  if (!floatingDragRowSupported()) {
    return null
  }
  const onMessage = (event: IpcMainEvent, raw: unknown): void =>
    safely('a page message', () => receive(event, raw))
  ipcMain.on(OWNERSHIP_FLOATING_ROW_CHANNEL, onMessage)
  return {
    view,
    dispose: () => {
      ipcMain.removeListener(OWNERSHIP_FLOATING_ROW_CHANNEL, onMessage)
      closeRow()
    }
  }
}
