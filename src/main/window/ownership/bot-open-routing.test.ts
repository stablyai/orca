import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import type { BotOpenRequest } from '#shared/window-ownership/bot-open-request'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '#shared/window-ownership/window-claims'
import { createWindowOwnershipSnapshotReader } from '#shared/window-ownership/window-ownership-snapshot-reader'
import { setWindowOwnershipReader } from '../../runtime/window-ownership/window-ownership-reader'
import * as focus from '../activation/focus-existing-window'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../app-window-registry'
import {
  consumePendingBotOpen,
  OWNERSHIP_BOT_OPEN_CHANNEL,
  registerBotOpenRoutingIpc,
  resetBotOpenRoutingState,
  routeBotOpenInMain
} from './bot-open-routing'

vi.mock('electron', () => ({ app: {}, BrowserWindow: {} }))

const first: BotOpenRequest = {
  hostId: 'runtime:paired',
  homeWorkspaceKey: 'folder:a',
  botId: 'a',
  target: { kind: 'item', uid: 'first' }
}
const other: BotOpenRequest = {
  ...first,
  homeWorkspaceKey: 'folder:b',
  botId: 'b',
  target: { kind: 'item', uid: 'other' }
}

type Delivery = [windowKey: string, target: BotOpenRequest['target']]

function windowContents(id: number, windowKey: string, delivered: Delivery[]): WebContents {
  const webContents = Object.assign(new EventEmitter(), {
    id,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: (_channel: string, request: BotOpenRequest) => delivered.push([windowKey, request.target])
  })
  const win = Object.assign(new EventEmitter(), { webContents, isDestroyed: () => false })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the registry and routing members are exercised.
  return registerAppWindow(win as unknown as BrowserWindow, {
    kind: 'bot',
    restore: 'none',
    windowKey
  }).window.webContents
}

async function startOpen() {
  vi.useFakeTimers({ toFake: ['Date'], now: 1000 })
  const delivered: Delivery[] = []
  const source = windowContents(1, MAIN_WINDOW_KEY, delivered)
  const destination = windowContents(2, 'second', delivered)
  const reader = createWindowOwnershipSnapshotReader()
  setWindowOwnershipReader(reader)
  function moveToSecond(...homes: BotOpenRequest[]) {
    const ownerByWorkspace = Object.fromEntries(
      homes.map((home) => [workspaceIdentityOf(home.hostId, home.homeWorkspaceKey), 'second'])
    )
    reader.update({ claims: [], ownerByWorkspace })
  }
  const desktop = { focused: source }
  vi.spyOn(focus, 'safelyRevealWindow').mockImplementation((win) => {
    desktop.focused = win.webContents
  })
  let receive: (event: IpcMainInvokeEvent, request: BotOpenRequest) => unknown
  registerBotOpenRoutingIpc(
    (channel, handler) => {
      if (channel === OWNERSHIP_BOT_OPEN_CHANNEL) {
        receive = handler
      }
    },
    () => {}
  )
  const reply = (sender: WebContents, request: BotOpenRequest) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: routing reads only the sender from this event.
    receive({ sender } as IpcMainInvokeEvent, request)
  await routeBotOpenInMain(first)
  const old = consumePendingBotOpen(source)!
  return { source, destination, old, moveToSecond, reply, desktop, delivered }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  resetBotOpenRoutingState()
  resetAppWindowRegistryForTests()
  setWindowOwnershipReader(null)
})

it('a late confirmation and cancellation cannot displace the newer click for the same Home', async () => {
  const { source, destination, old, moveToSecond, reply, delivered } = await startOpen()
  moveToSecond(first)
  await routeBotOpenInMain({ ...first, target: { kind: 'item', uid: 'new' } })
  const confirming = reply(source, old)
  await reply(source, { ...old, itemOpenCancelled: true })
  await confirming
  const current = consumePendingBotOpen(destination)!
  expect(current.target).toEqual({ kind: 'item', uid: 'new' })

  // A stale cancellation must not invalidate the new click if Home moves back.
  moveToSecond()
  await reply(destination, current)
  expect(delivered).toEqual([
    [MAIN_WINDOW_KEY, { kind: 'item', uid: 'new', forwardedClickAt: 1000 }]
  ])
})

it('a newer question for another Home occupies the window until it is cancelled', async () => {
  const { source, destination, old, moveToSecond, reply } = await startOpen()
  moveToSecond(first, other)
  await routeBotOpenInMain(other)
  expect(await reply(source, old)).toEqual({ ok: false, occupied: true })
  const current = consumePendingBotOpen(destination)!
  expect(current.target).toEqual({ kind: 'item', uid: 'other' })
  await reply(destination, { ...current, itemOpenCancelled: true })
  expect(await reply(destination, current)).toEqual({ ok: true })
})

it('preserves the original click through a move once the competing question expires', async () => {
  const { source, destination, old, moveToSecond, reply, desktop } = await startOpen()
  moveToSecond(other)
  await routeBotOpenInMain(other)
  desktop.focused = source
  vi.setSystemTime(61000)
  moveToSecond(first)
  await reply(source, old)
  expect(consumePendingBotOpen(destination)).toMatchObject({
    itemOpenOrder: old.itemOpenOrder,
    target: { kind: 'item', uid: 'first', forwardedClickAt: 1000 }
  })
  expect(desktop.focused).toBe(source)
})

it('a question replaced before startup cannot keep blocking another Home', async () => {
  const { source, destination, old, moveToSecond, reply, delivered } = await startOpen()
  moveToSecond(other)
  await routeBotOpenInMain(other)
  await routeBotOpenInMain({ ...other, target: { kind: 'home' } })
  expect(consumePendingBotOpen(destination)?.target).toEqual({ kind: 'home' })
  moveToSecond(first)
  await reply(source, old)
  expect(delivered).toEqual([['second', { kind: 'item', uid: 'first', forwardedClickAt: 1000 }]])
})
