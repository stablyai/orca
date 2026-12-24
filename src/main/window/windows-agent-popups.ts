import { join } from 'node:path'
import {
  app,
  BaseWindow,
  powerMonitor,
  screen,
  WebContentsView,
  type Display,
  type IpcMainEvent,
  type Rectangle
} from 'electron'
import { agentPopupBounds, resolveAgentPopupDisplay } from './agent-popup-placement'
import type { AgentPopup, AgentPopupPosition } from '../../shared/notifications/agent-popup'
import type {
  NotificationDispatchResult,
  NotificationSettings
} from '../../shared/notifications/notification-settings-types'
import { isWindowlessLaunch } from './activation/foreground-activation-policy'
import { desktopRendererHtmlPath } from './desktop-bundle-paths'
import { resolveMainBundleDir } from '../worker-threads/worker-thread-entry-path'

type Entry = {
  card: AgentPopup
  onOpen: (() => void) | undefined
  release: () => void
  finish?: (result: NotificationDispatchResult) => void
}

const maxCards = 3
let nextId = 0
const stacks = new Map<string, ReturnType<typeof createStack>>()
const activeCards = new Map<number, () => void>()

function isLocked(): boolean {
  return powerMonitor.getSystemIdleState(60) === 'locked'
}

export function showAgentPopup(
  card: Omit<AgentPopup, 'id'>,
  settings: Pick<NotificationSettings, 'windowsAgentPopupDisplay' | 'windowsAgentPopupPosition'>,
  anchor: Rectangle | undefined,
  onOpen: (() => void) | undefined,
  onDismiss: (close: () => void) => () => void
): Promise<NotificationDispatchResult> {
  if (isWindowlessLaunch() || isLocked()) {
    return Promise.resolve({ delivered: false, reason: 'not-displayed' })
  }
  try {
    const display = resolveAgentPopupDisplay(screen, settings.windowsAgentPopupDisplay, anchor)
    const stack = getStack(display, settings.windowsAgentPopupPosition)
    const id = ++nextId
    return new Promise((resolve) => {
      // 분리 중인 화면에서 주 화면으로 넘어가도 같은 취소 핸들과 제한 시간을 유지한다.
      const dismiss = (): void => activeCards.get(id)?.()
      const timeout = setTimeout(dismiss, 5000)
      stack.add({
        card: { ...card, id },
        onOpen,
        release: onDismiss(dismiss),
        finish(result) {
          clearTimeout(timeout)
          resolve(result)
        }
      })
    })
  } catch (error) {
    console.warn('[agent-popups] Could not create popup', error)
    return Promise.resolve({ delivered: false, reason: 'not-displayed' })
  }
}

function getStack(display: Display, position: AgentPopupPosition) {
  const key = `${display.id}:${position}`
  let stack = stacks.get(key)
  if (!stack) {
    stack = createStack(display, position, () => stacks.delete(key))
    stacks.set(key, stack)
  }
  return stack
}

function createStack(target: Display, position: AgentPopupPosition, onClosed: () => void) {
  const initial = agentPopupBounds(target.workArea, position, 1)
  const window = new BaseWindow({
    title: 'Orca',
    ...initial,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true
  })
  const view = new WebContentsView({
    webPreferences: {
      preload: join(resolveMainBundleDir(__dirname), 'agent-popups-preload.js'),
      partition: 'orca-agent-popups',
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })
  const contents = view.webContents
  view.setBackgroundColor('#00000000')
  window.contentView.addChildView(view)
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event) => event.preventDefault())
  contents.session.setPermissionRequestHandler((_sender, _permission, callback) => callback(false))
  contents.session.setPermissionCheckHandler(() => false)

  const cards = new Map<number, Entry>()
  let height = 1
  let loaded = false
  let revision = 0

  function place(): void {
    const display = screen.getAllDisplays().find(({ id }) => id === target.id)
    if (!display) {
      // 이미 표시한 미리보기는 닫고 첫 표시를 기다리는 카드만 주 화면으로 넘긴다.
      try {
        const primary = screen.getPrimaryDisplay()
        if (primary.id !== target.id && !isLocked()) {
          for (const [id, entry] of cards) {
            if (entry.finish) {
              getStack(primary, position).add(entry)
              cards.delete(id)
            }
          }
        }
      } catch (error) {
        console.warn('[agent-popups] Could not move pending popup', error)
      }
      close()
      return
    }
    const bounds = agentPopupBounds(display.workArea, position, height)
    window.setBounds(bounds)
    view.setBounds({ ...bounds, x: 0, y: 0 })
  }

  function render(): void {
    if (!cards.size) {
      window.destroy()
    } else if (loaded) {
      contents.send(
        'agentPopups:cards',
        Array.from(cards.values(), (entry) => entry.card),
        ++revision
      )
    }
  }

  function remove(id: number): void {
    const entry = cards.get(id)
    if (!entry) {
      return
    }
    cards.delete(id)
    activeCards.delete(id)
    entry.release()
    entry.finish?.({ delivered: false, reason: 'not-displayed' })
  }

  function close(): void {
    window.destroy()
  }

  function fromPopup(event: IpcMainEvent): boolean {
    return (
      event.sender === contents &&
      !contents.isDestroyed() &&
      event.senderFrame === contents.mainFrame
    )
  }

  // 대기 중에 읽거나 교체한 카드가 이전 화면 크기 응답으로 다시 열리지 않게 한다.
  contents.ipc.on('agentPopups:fit', (event, version: unknown, size: unknown) => {
    if (
      !fromPopup(event) ||
      revision !== version ||
      !cards.size ||
      typeof size !== 'number' ||
      !Number.isFinite(size) ||
      size < 1
    ) {
      return
    }
    if (isLocked()) {
      close()
      return
    }
    height = Math.min(600, Math.ceil(size))
    place()
    if (window.isDestroyed()) {
      return
    }
    if (!window.isVisible()) {
      window.showInactive()
    }
    for (const entry of cards.values()) {
      entry.finish?.({ delivered: true })
      entry.finish = undefined
    }
  })
  contents.ipc.on('agentPopups:dismiss', (event, id: unknown) => {
    if (!fromPopup(event) || typeof id !== 'number' || !cards.has(id)) {
      return
    }
    remove(id)
    render()
  })
  contents.ipc.on('agentPopups:open', (event, id: unknown) => {
    if (!fromPopup(event) || typeof id !== 'number' || !cards.has(id)) {
      return
    }
    const open = cards.get(id)?.onOpen
    remove(id)
    render()
    if (!isLocked()) {
      open?.()
    }
  })

  powerMonitor.on('lock-screen', close)
  screen.on('display-added', place)
  screen.on('display-metrics-changed', place)
  screen.on('display-removed', place)
  contents.once('render-process-gone', close)
  contents.once('unresponsive', close)
  window.once('closed', () => {
    onClosed()
    powerMonitor.off('lock-screen', close)
    screen.off('display-added', place)
    screen.off('display-metrics-changed', place)
    screen.off('display-removed', place)
    contents.off('render-process-gone', close)
    contents.off('unresponsive', close)
    for (const id of cards.keys()) {
      remove(id)
    }
    if (!contents.isDestroyed()) {
      contents.close()
    }
  })

  view.setBounds({ ...initial, x: 0, y: 0 })
  const loading =
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? contents.loadURL(`${process.env.ELECTRON_RENDERER_URL}/agent-popups.html`)
      : contents.loadFile(desktopRendererHtmlPath('agent-popups.html'))
  void loading
    .then(() => {
      if (window.isDestroyed()) {
        return
      }
      loaded = true
      render()
    })
    .catch((error: unknown) => {
      if (!window.isDestroyed()) {
        console.warn('[agent-popups] Could not load popup', error)
        close()
      }
    })

  return {
    add(entry: Entry): void {
      const id = entry.card.id
      cards.set(id, entry)
      // 같은 ID의 취소 대상만 교체해 화면을 옮겨도 카드의 도착 순서를 유지한다.
      activeCards.set(id, () => {
        remove(id)
        render()
      })
      if (activeCards.size > maxCards) {
        activeCards.values().next().value?.()
      }
      render()
    }
  }
}
