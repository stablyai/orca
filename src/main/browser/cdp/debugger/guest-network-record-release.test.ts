import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { noteGuestNetworkCommand } from './guest-network-record-release'

type Page = {
  debugger: EventEmitter
  isDevToolsOpened: () => boolean
  devToolsWebContents: object | null
}
const pages: Page[] = []
vi.mock('electron', () => ({ webContents: { getAllWebContents: () => pages } }))

function openPage() {
  const sent: unknown[] = []
  const sendCommand = async (...command: unknown[]) => void sent.push(command)
  const page = {
    sent,
    connected: true,
    devToolsOpen: false,
    docked: false,
    get devToolsWebContents(): object | null {
      return page.docked ? {} : null
    },
    debugger: Object.assign(new EventEmitter(), { isAttached: () => true, sendCommand }),
    isDestroyed: () => false,
    isDevToolsOpened: () => page.devToolsOpen,
    send: (method: string) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the release reads only these members.
      noteGuestNetworkCommand(page as unknown as WebContents, method, () => page.connected),
    poll: async (sessionId = '') => {
      page.debugger.emit('message', {}, 'Network.requestWillBeSent', {}, sessionId)
      page.debugger.emit('message', {}, 'Network.requestWillBeSent', {}, sessionId)
      await Promise.resolve()
      return sent.splice(0)
    }
  }
  pages.push(page)
  return page
}

afterEach(() => pages.splice(0).forEach((page) => page.debugger.emit('detach')))

it('turns Network off once the client that enabled it is gone', async () => {
  const page = openPage()
  page.send('Network.enable')
  page.send('Network.getResponseBody')
  expect(await page.poll()).toEqual([])
  page.connected = false
  expect(await page.poll()).toEqual([['Network.disable', {}, undefined]])
  expect(await page.poll('frame')).toEqual([['Network.disable', {}, 'frame']])
  page.connected = true
  expect(await page.poll()).toEqual([])
})

it('never resets network state that a client or DevTools set', async () => {
  const page = openPage()
  const other = openPage()
  page.send('Network.enable')
  page.connected = false
  other.devToolsOpen = true
  expect(await page.poll()).toEqual([])
  other.devToolsOpen = false
  other.docked = true
  expect(await page.poll()).toEqual([])
  other.docked = false
  other.send('Network.setExtraHTTPHeaders')
  other.connected = false
  expect(await other.poll()).toEqual([])
  expect(await page.poll()).toHaveLength(1)
  other.send('Network.emulateNetworkConditions')
  expect(await page.poll()).toEqual([])
  other.debugger.emit('detach')
  expect(await page.poll()).toHaveLength(1)
})
