import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { beforeEach, expect, it, vi } from 'vitest'

const electron = await vi.hoisted(async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  return { ipc: new Emitter(), quit: vi.fn(), relaunch: vi.fn(), announce: vi.fn() }
})
const windows: { window: unknown }[] = vi.hoisted(() => [])

vi.mock('electron', () => ({ app: { quit: electron.quit }, ipcMain: electron.ipc }))
vi.mock('../../startup/quit/app-relaunch', () => ({
  relaunchAppIfPossible: electron.relaunch,
  announceRuntimeRelaunch: electron.announce
}))
vi.mock('../../window/app-window-registry', () => ({ fullAppWindows: () => windows }))

import { restartToFinishMove } from './restart-to-finish-move'

/** A window whose page answers the preparation request only when told to. */
function openWindow() {
  const sent: string[] = []
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (channel: string) => sent.push(channel),
    mainFrame: {
      send: (channel: string, id: string) => {
        sent.push(channel)
        requestId = id
      }
    }
  })
  let requestId = ''
  windows.push({ window: Object.assign(new EventEmitter(), { webContents: contents }) })
  return {
    sent,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the restart only checks and messages the sender.
    contents: contents as unknown as BrowserWindow['webContents'],
    answer: (ok: boolean) =>
      electron.ipc.emit(
        'app:native-unload-prepared',
        { sender: contents, senderFrame: contents.mainFrame },
        { requestId, ok }
      )
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  windows.length = 0
  electron.quit.mockClear()
  electron.relaunch.mockReset().mockReturnValue(true)
  electron.announce.mockReset()
  return () => vi.useRealTimers()
})

it('quits only after every window has kept its unsaved files', async () => {
  const main = openWindow()
  const second = openWindow()

  restartToFinishMove({ sender: main.contents }, 'wsl-drive-conversion')
  main.answer(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(electron.quit).not.toHaveBeenCalled()

  second.answer(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(electron.relaunch).toHaveBeenCalledWith('wsl-drive-conversion')
  expect(electron.quit).toHaveBeenCalledOnce()
  expect(main.sent).not.toContain('app:native-unload-canceled')
})

it('gives the other windows back when one has to ask about its files', async () => {
  const main = openWindow()
  const second = openWindow()

  restartToFinishMove({ sender: main.contents }, 'wsl-drive-conversion')
  main.answer(true)
  second.answer(false)
  await vi.advanceTimersByTimeAsync(1_000)

  expect(main.sent).toEqual(['app:prepare-native-unload', 'app:native-unload-canceled'])
  expect(electron.quit).toHaveBeenCalledOnce()
})

it('tells surviving terminals that Orca comes back before it quits', async () => {
  let written = (): void => {}
  electron.announce.mockReturnValue(new Promise<void>((resolve) => (written = resolve)))
  const main = openWindow()

  restartToFinishMove({ sender: main.contents }, 'wsl-drive-conversion')
  main.answer(true)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(electron.announce).toHaveBeenCalledOnce()
  expect(electron.quit).not.toHaveBeenCalled()

  written()
  await vi.advanceTimersByTimeAsync(0)
  expect(electron.quit).toHaveBeenCalledOnce()
})

it('quits without that promise when the relaunch could not be registered', async () => {
  electron.relaunch.mockReturnValue(false)
  const main = openWindow()

  restartToFinishMove({ sender: main.contents }, 'wsl-drive-conversion')
  main.answer(true)
  await vi.advanceTimersByTimeAsync(1_000)

  expect(electron.announce).not.toHaveBeenCalled()
  expect(electron.quit).toHaveBeenCalledOnce()
})
