import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH,
  NATIVE_CHAT_VISUAL_GUEST_THEME_READ,
  type NativeChatVisualTheme
} from '../../shared/native-chat/visuals/native-chat-visual-shell'

type IpcListener = (...args: unknown[]) => void

const ipcListeners = vi.hoisted(() => new Map<string, Set<IpcListener>>())
const userDataPath = join(tmpdir(), 'orca-visual-guest-theme-test')

vi.mock('electron', async () => {
  const { EventEmitter: NodeEventEmitter } = await import('node:events')
  let nextId = 1
  class FakeWebContents extends NodeEventEmitter {
    id = nextId++
    mainFrame = { url: 'about:blank' }
    hostWebContents: FakeWebContents | null = null
    session = {}
    #destroyed = false
    isDestroyed = (): boolean => this.#destroyed
    getType = (): string => 'window'
    send = (): void => {}
    destroy = (): void => {
      if (this.#destroyed) {
        return
      }
      this.#destroyed = true
      this.emit('destroyed')
    }
  }
  class FakeBrowserWindow extends NodeEventEmitter {
    webContents = new FakeWebContents()
    destroy = (): void => {
      this.webContents.destroy()
    }
  }
  return {
    BrowserWindow: FakeBrowserWindow,
    ipcMain: {
      on: (channel: string, listener: IpcListener) => {
        let set = ipcListeners.get(channel)
        if (!set) {
          set = new Set()
          ipcListeners.set(channel, set)
        }
        set.add(listener)
      },
      removeListener: (channel: string, listener: IpcListener) => {
        ipcListeners.get(channel)?.delete(listener)
      }
    }
  }
})

vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => userDataPath
}))

vi.mock('../browser/site-settings/display/browser-site-display-controller', () => ({
  browserSiteDisplayController: {
    onGuestDocumentStart: () => {},
    setGuestColorSchemeFallback: () => {},
    onMainFrameNavigationCommitted: () => {},
    onGuestRetired: () => {}
  }
}))

vi.mock('../browser/sessions/profiles/browser-session-local-profile', () => ({
  localBrowserProfileIdForSession: () => null
}))

const { BrowserWindow } = await import('electron')
const { installNativeChatVisualGuestTheme } = await import('./native-chat-visual-guest-theme')

type FakeWebContents = EventEmitter & {
  id: number
  mainFrame: { url: string }
  hostWebContents: unknown
  session: object
  isDestroyed: () => boolean
  getType: () => string
  send: () => void
  destroy: () => void
}

let nextGuestId = 10_000

function createFakeWebContents(options?: {
  type?: string
  hostWebContents?: unknown
  url?: string
}): FakeWebContents {
  let destroyed = false
  const emitter = new EventEmitter()
  return Object.assign(emitter, {
    id: nextGuestId++,
    mainFrame: { url: options?.url ?? 'about:blank' },
    hostWebContents: options?.hostWebContents ?? null,
    session: {},
    isDestroyed: () => destroyed,
    getType: () => options?.type ?? 'window',
    send: () => {},
    destroy: () => {
      if (destroyed) {
        return
      }
      destroyed = true
      emitter.emit('destroyed')
    }
  })
}

function sendSync(
  channel: string,
  sender: { mainFrame: { url: string } },
  payload?: unknown
): {
  answered: boolean
  returnValue: unknown
} {
  let answered = false
  let value: unknown = undefined
  const event: {
    sender: { mainFrame: { url: string } }
    senderFrame: { url: string }
    returnValue?: unknown
  } = {
    sender,
    senderFrame: sender.mainFrame
  }
  Object.defineProperty(event, 'returnValue', {
    configurable: true,
    get: () => value,
    set: (next: unknown) => {
      // Electron's sync IPC sends the reply on the first returnValue assignment.
      if (!answered) {
        answered = true
        value = next
      }
    }
  })
  for (const listener of Array.from(ipcListeners.get(channel) ?? [])) {
    listener(event, payload)
  }
  return { answered, returnValue: value }
}

const installedWindows: InstanceType<typeof BrowserWindow>[] = []

function installHostWindow(): InstanceType<typeof BrowserWindow>['webContents'] {
  const window = new BrowserWindow()
  installedWindows.push(window)
  installNativeChatVisualGuestTheme(window)
  return window.webContents
}

const VALID_DARK_THEME: NativeChatVisualTheme = {
  colorScheme: 'dark',
  tokens: { '--background': '#111111' }
}

const VALID_LIGHT_THEME: NativeChatVisualTheme = {
  colorScheme: 'light',
  tokens: { '--background': '#ffffff' }
}

const VISUAL_GUEST_URL = pathToFileURL(
  join(userDataPath, 'chat-scratch', '0123456789abcdef0123456789abcdef', 'visual.html')
).href

afterEach(() => {
  while (installedWindows.length > 0) {
    installedWindows.pop()?.destroy()
  }
})

describe('installNativeChatVisualGuestTheme', () => {
  it('answers synchronous publish and read requests from non-main senders with null', () => {
    const mainWebContents = installHostWindow()
    const secondWindow = createFakeWebContents()
    const mainGuest = createFakeWebContents({
      type: 'webview',
      hostWebContents: mainWebContents,
      url: VISUAL_GUEST_URL
    })
    const secondWindowGuest = createFakeWebContents({
      type: 'webview',
      hostWebContents: secondWindow,
      url: VISUAL_GUEST_URL
    })

    expect(
      sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, mainWebContents, VALID_DARK_THEME)
    ).toEqual({
      answered: true,
      returnValue: null
    })

    expect(
      sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, secondWindow, VALID_LIGHT_THEME)
    ).toEqual({
      answered: true,
      returnValue: null
    })

    expect(sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, secondWindowGuest)).toEqual({
      answered: true,
      returnValue: null
    })
    expect(sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, secondWindow)).toEqual({
      answered: true,
      returnValue: null
    })

    const mainGuestReply = sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, mainGuest)
    expect(mainGuestReply.answered).toBe(true)
    expect(mainGuestReply.returnValue).toMatchObject({ colorScheme: 'dark' })
  })

  it('keeps themes isolated when multiple host windows install the handler', () => {
    const firstWindow = installHostWindow()
    const secondWindow = installHostWindow()
    const firstGuest = createFakeWebContents({
      type: 'webview',
      hostWebContents: firstWindow,
      url: VISUAL_GUEST_URL
    })
    const secondGuest = createFakeWebContents({
      type: 'webview',
      hostWebContents: secondWindow,
      url: VISUAL_GUEST_URL
    })

    sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, firstWindow, VALID_DARK_THEME)
    sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_PUBLISH, secondWindow, VALID_LIGHT_THEME)

    expect(sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, firstGuest).returnValue).toMatchObject({
      colorScheme: 'dark'
    })
    expect(sendSync(NATIVE_CHAT_VISUAL_GUEST_THEME_READ, secondGuest).returnValue).toMatchObject({
      colorScheme: 'light'
    })
  })
})
