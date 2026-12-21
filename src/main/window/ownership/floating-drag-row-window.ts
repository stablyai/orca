import {
  ipcMain,
  screen,
  type BrowserWindow,
  type HandlerDetails,
  type IpcMainEvent,
  type WebContents,
  type WindowOpenHandlerResponse
} from 'electron'
import {
  FLOATING_DRAG_ROW_FRAME_NAME,
  FLOATING_DRAG_ROW_PLATFORMS,
  floatingRowBounds,
  OWNERSHIP_FLOATING_ROW_CHANNEL,
  OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL,
  parseFloatingRowMessage,
  type FloatingRowEvent,
  type FloatingRowPlacement
} from '../../../shared/window-ownership/floating-drag-row-contract'
import { markHiddenHelperContents } from '../../browser/hidden-helper-window'
import { isBackgroundLaunch } from '../activation/foreground-activation-policy'
import { windowOfSender } from '../app-window-registry'

const PING_INTERVAL_MS = 1000
const SILENCE_LIMIT_MS = 3500

type FloatingRow = {
  readonly window: BrowserWindow
  readonly source: WebContents
  readonly detach: () => void
  shown: boolean
  refused: boolean
  heardAt: number
  heartbeat?: ReturnType<typeof setInterval>
}

// One pointer, so at most one floating row across every window.
let row: FloatingRow | null = null
const shownListeners = new Set<() => void>()

function send(target: WebContents, event: FloatingRowEvent): void {
  if (!target.isDestroyed()) {
    target.send(OWNERSHIP_FLOATING_ROW_EVENT_CHANNEL, event)
  }
}

function setShown(current: FloatingRow, shown: boolean): void {
  if (current.shown !== shown) {
    current.shown = shown
    clearInterval(current.heartbeat)
    if (shown) {
      current.heardAt = Date.now()
      current.heartbeat = setInterval(checkPage, PING_INTERVAL_MS)
    }
    for (const listener of shownListeners) {
      listener()
    }
  }
}

/** Main keeps the time: a covered page's own timers are slowed, but it still answers a message. */
function checkPage(): void {
  if (!row) {
    return
  }
  if (Date.now() - row.heardAt > SILENCE_LIMIT_MS) {
    closeRow()
  } else {
    send(row.source, { type: 'ping' })
  }
}

function closeRow(): void {
  const current = row
  if (!current) {
    return
  }
  row = null
  current.detach()
  if (!current.window.isDestroyed()) {
    current.window.destroy()
  }
  setShown(current, false)
}

/** Allows only the page's own blank row window; null leaves the caller's policy in charge. */
export function floatingDragRowOpenResponse(
  opener: WebContents,
  details: Pick<HandlerDetails, 'url' | 'frameName' | 'features'>,
  platform: string = process.platform
): WindowOpenHandlerResponse | null {
  const source = windowOfSender(opener)
  if (
    details.url !== 'about:blank' ||
    details.frameName !== FLOATING_DRAG_ROW_FRAME_NAME ||
    details.features !== '' ||
    !FLOATING_DRAG_ROW_PLATFORMS.includes(platform) ||
    source?.trust !== 'full'
  ) {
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
      ...(platform === 'darwin' ? { type: 'panel', hiddenInMissionControl: true } : {}),
      webPreferences: { preload: undefined, webviewTag: false, zoomMode: 'isolated' }
    }
  }
}

export function adoptFloatingDragRow(source: WebContents, window: BrowserWindow): void {
  closeRow()
  const contents = window.webContents
  markHiddenHelperContents(contents)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.setZoomFactor(source.getZoomFactor())
  window.setIgnoreMouseEvents(true)
  window.setAlwaysOnTop(true, 'pop-up-menu')

  const onSourceNavigation = (details: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    if (details.isMainFrame && !details.isSameDocument) {
      closeRow()
    }
  }
  source.on('did-start-navigation', onSourceNavigation)
  source.once('render-process-gone', closeRow)
  source.once('destroyed', closeRow)
  window.once('closed', closeRow)
  row = {
    window,
    source,
    shown: false,
    refused: false,
    heardAt: Date.now(),
    detach: () => {
      source.off('did-start-navigation', onSourceNavigation)
      source.off('render-process-gone', closeRow)
      source.off('destroyed', closeRow)
      window.off('closed', closeRow)
    }
  }
}

function placeRow(current: FloatingRow, placement: FloatingRowPlacement): void {
  // Main's reading is right on every monitor; page coordinates are not when scaling is mixed.
  const pointer = isBackgroundLaunch() ? placement.pointer : screen.getCursorScreenPoint()
  current.window.setBounds(floatingRowBounds(pointer, placement, current.source.getZoomFactor()))
  if (current.shown) {
    return
  }
  if (!isBackgroundLaunch()) {
    current.window.showInactive()
  }
  setShown(current, true)
  send(current.source, { type: 'shown' })
}

export type FloatingDragRowView = {
  isShownFor: (sourceWebContentsId: number) => boolean
  setRefused: (sourceWebContentsId: number, refused: boolean) => void
  onShownChanged: (listener: () => void) => () => void
}

export const floatingDragRowView: FloatingDragRowView = {
  isShownFor: (id) => row?.shown === true && row.source.id === id,
  setRefused: (id, refused) => {
    if (row && row.source.id === id && row.refused !== refused) {
      row.refused = refused
      send(row.source, { type: 'refused', refused })
    }
  },
  onShownChanged: (listener) => {
    shownListeners.add(listener)
    return () => shownListeners.delete(listener)
  }
}

export function registerFloatingDragRowIpc(): () => void {
  const onMessage = (event: IpcMainEvent, raw: unknown): void => {
    const message = parseFloatingRowMessage(raw)
    if (!message || !row || row.source !== event.sender || row.window.isDestroyed()) {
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
  ipcMain.on(OWNERSHIP_FLOATING_ROW_CHANNEL, onMessage)
  return () => {
    ipcMain.removeListener(OWNERSHIP_FLOATING_ROW_CHANNEL, onMessage)
    closeRow()
  }
}
