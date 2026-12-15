import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { IpcHandleListener } from '../ipc/lazy-ipc-handle-group'
import type { Store } from '../persistence/loading-store/store'
import type { StatsCollector } from '../stats/collector'

type MockWindow = {
  isDestroyed: () => boolean
  webContents: { id: number; send: ReturnType<typeof vi.fn> }
}

const mocks = vi.hoisted(() => {
  const state: {
    windows: MockWindow[]
    mainWin: MockWindow | null
    checkOrcaStarred: ReturnType<typeof vi.fn<() => Promise<boolean | null>>>
    runStarNagDirectStarAttempt: ReturnType<typeof vi.fn<() => Promise<boolean>>>
  } = {
    windows: [],
    mainWin: null,
    checkOrcaStarred: vi.fn<() => Promise<boolean | null>>(async () => null),
    runStarNagDirectStarAttempt: vi.fn<() => Promise<boolean>>(async () => true)
  }
  return state
})

vi.mock('electron', () => ({
  app: { getVersion: () => '1.5.0' },
  BrowserWindow: {
    getAllWindows: () => mocks.windows
  },
  ipcMain: { handle: vi.fn() }
}))

vi.mock('../window/app-window-registry', () => ({
  mainWindow: () => mocks.mainWin
}))

vi.mock('../github/client/fetch/orca-star', () => ({
  checkOrcaStarred: () => mocks.checkOrcaStarred()
}))

vi.mock('./direct-star-attempt', () => ({
  runStarNagDirectStarAttempt: () => mocks.runStarNagDirectStarAttempt()
}))

vi.mock('../telemetry/client', () => ({
  track: vi.fn()
}))

import { StarNagService } from './service'

function makeWindow(id: number) {
  return {
    isDestroyed: () => false,
    webContents: {
      id,
      send: vi.fn()
    }
  }
}

function makeEvent(senderId: number): IpcMainInvokeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only read event.sender.id on the IPC invoke event.
  return { sender: { id: senderId } } as unknown as IpcMainInvokeEvent
}

function createHarness() {
  let ui: Partial<PersistedUIState> = {
    starNagCompleted: false,
    starNagDeferredUntil: null,
    starNagNextThreshold: 5,
    starNagBaselineAgents: 0
  }
  const storeDouble = {
    getUI: () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: StarNagService only reads/writes starNag* UI fields.
      return ui as PersistedUIState
    },
    updateUI: (patch: Partial<PersistedUIState>) => {
      ui = { ...ui, ...patch }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store double for StarNagService.
  const store = storeDouble as unknown as Store
  const statsDouble = {
    getTotalAgentsSpawned: () => 0,
    onAgentStarted: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal StatsCollector double for StarNagService.
  const stats = statsDouble as unknown as StatsCollector
  const handlers = new Map<string, IpcHandleListener>()
  const service = new StarNagService(store, stats)
  service.registerIpcHandlers({
    handle: (channel, listener) => {
      handlers.set(channel, listener)
    }
  })
  const invoke = async (channel: string, senderId: number) => {
    const handler = handlers.get(channel)
    if (!handler) {
      throw new Error(`Missing handler: ${channel}`)
    }
    return await handler(makeEvent(senderId))
  }
  return { invoke }
}

describe('StarNagService hide broadcasts', () => {
  beforeEach(() => {
    mocks.checkOrcaStarred.mockReset()
    mocks.runStarNagDirectStarAttempt.mockReset()
  })

  it('excludes the initiating window on onboarding toast openWeb so success feedback stays visible', async () => {
    const mainWin = makeWindow(1)
    const otherWin = makeWindow(2)
    mocks.mainWin = mainWin
    mocks.windows = [mainWin, otherWin]
    mocks.checkOrcaStarred.mockResolvedValue(null)
    const { invoke } = createHarness()

    await invoke('star-nag:onboardingCompleted', 1)
    expect(mainWin.webContents.send).toHaveBeenCalledWith('star-nag:show', {
      mode: 'web',
      surface: 'toast'
    })
    mainWin.webContents.send.mockClear()
    otherWin.webContents.send.mockClear()

    await invoke('star-nag:openWeb', 1)

    expect(mainWin.webContents.send).not.toHaveBeenCalledWith('star-nag:hide')
    expect(otherWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')
  })

  it('excludes the initiating window on onboarding toast direct star success while hiding other windows', async () => {
    const mainWin = makeWindow(1)
    const otherWin = makeWindow(2)
    mocks.mainWin = mainWin
    mocks.windows = [mainWin, otherWin]
    mocks.checkOrcaStarred.mockResolvedValue(false)
    mocks.runStarNagDirectStarAttempt.mockResolvedValue(true)
    const { invoke } = createHarness()

    await invoke('star-nag:onboardingCompleted', 1)
    expect(mainWin.webContents.send).toHaveBeenCalledWith('star-nag:show', {
      mode: 'gh',
      surface: 'toast'
    })
    mainWin.webContents.send.mockClear()
    otherWin.webContents.send.mockClear()

    await expect(invoke('star-nag:starOrca', 1)).resolves.toBe(true)

    expect(mainWin.webContents.send).not.toHaveBeenCalledWith('star-nag:hide')
    expect(otherWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')
  })

  it('still broadcasts hide to every window for Later, Close, and ordinary card actions', async () => {
    const mainWin = makeWindow(1)
    const otherWin = makeWindow(2)
    mocks.mainWin = mainWin
    mocks.windows = [mainWin, otherWin]
    mocks.checkOrcaStarred.mockResolvedValue(false)
    const { invoke } = createHarness()

    await invoke('star-nag:onboardingCompleted', 1)
    mainWin.webContents.send.mockClear()
    otherWin.webContents.send.mockClear()
    await invoke('star-nag:later', 1)
    expect(mainWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')
    expect(otherWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')

    mainWin.webContents.send.mockClear()
    otherWin.webContents.send.mockClear()
    await invoke('star-nag:forceShow', 1)
    await invoke('star-nag:openWeb', 1)
    expect(mainWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')
    expect(otherWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')

    mainWin.webContents.send.mockClear()
    otherWin.webContents.send.mockClear()
    await invoke('star-nag:forceShow', 1)
    await invoke('star-nag:dismiss', 1)
    expect(mainWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')
    expect(otherWin.webContents.send).toHaveBeenCalledWith('star-nag:hide')
  })
})
