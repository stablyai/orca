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
  mainWindow: () => mocks.mainWin,
  fullAppWindows: () => mocks.windows.map((win) => ({ webContentsId: win.webContents.id })),
  isAppWindowRendererCrashed: () => false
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
import { shouldShowStarNagThresholdPrompt } from './threshold-trigger'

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

function createHarness(initialUI: Partial<PersistedUIState> = {}) {
  let ui: Partial<PersistedUIState> = {
    starNagCompleted: false,
    starNagDeferredUntil: null,
    starNagNextThreshold: 5,
    starNagBaselineAgents: 0,
    ...initialUI
  }
  const storeDouble = {
    getOnboardingProgress: () => ui,
    saveStarNagCleanAgentRuns: (runs: number) => {
      ui = { ...ui, starNagCleanAgentRuns: runs }
    },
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
  return { invoke, getUI: () => ui }
}

describe('StarNagService hide broadcasts', () => {
  beforeEach(() => {
    mocks.checkOrcaStarred.mockReset()
    mocks.runStarNagDirectStarAttempt.mockReset()
  })

  it('broadcasts hide to every window for Later, Close, and ordinary card actions', async () => {
    const mainWin = makeWindow(1)
    const otherWin = makeWindow(2)
    mocks.mainWin = mainWin
    mocks.windows = [mainWin, otherWin]
    const { invoke } = createHarness()

    await invoke('star-nag:forceShow', 1)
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

describe('StarNagService agent value moment', () => {
  beforeEach(() => {
    mocks.checkOrcaStarred.mockReset()
    mocks.checkOrcaStarred.mockResolvedValue(false)
    mocks.mainWin = makeWindow(1)
    mocks.windows = [mocks.mainWin]
  })

  it('counts one copy per transition while the main window is closed and leaves the ask unspent', async () => {
    const { invoke, getUI } = createHarness({ starNagCleanAgentRuns: 2 })
    mocks.windows = [makeWindow(2), makeWindow(3)]
    await invoke('star-nag:agentValueMoment', 2)
    expect(getUI().starNagCleanAgentRuns).toBe(2)
    mocks.mainWin = null
    await invoke('star-nag:agentValueMoment', 3)
    expect(getUI().starNagCleanAgentRuns).toBe(2)
    await expect(invoke('star-nag:agentValueMoment', 2)).resolves.toEqual({ status: 'skipped' })
    expect(getUI().starNagCleanAgentRuns).toBe(3)
    expect(getUI().starNagAgentValueMomentAppVersion).toBeUndefined()
    mocks.mainWin = makeWindow(4)
    await expect(invoke('star-nag:agentValueMoment', 4)).resolves.toEqual({
      status: 'ready',
      mode: 'gh'
    })
  })

  it('waits for three clean runs without spending the one-time ask', async () => {
    const { invoke, getUI } = createHarness()

    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({ status: 'waiting' })
    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({ status: 'waiting' })
    expect(getUI().starNagAgentValueMomentAppVersion).toBeUndefined()
    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({
      status: 'ready',
      mode: 'gh'
    })
  })

  it('counts runs before onboarding settles but asks only once settled', async () => {
    const { invoke, getUI } = createHarness({ onboardingSettled: false, starNagCleanAgentRuns: 2 })

    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({ status: 'skipped' })
    expect(getUI().starNagCleanAgentRuns).toBe(3)
    expect(getUI().starNagAgentValueMomentAppVersion).toBeUndefined()

    const settled = createHarness({ ...getUI(), onboardingSettled: true })
    await expect(settled.invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({
      status: 'ready',
      mode: 'gh'
    })
  })

  it('skips immediately without incrementing clean runs when already completed', async () => {
    const { invoke, getUI } = createHarness({
      starNagCompleted: true,
      onboardingSettled: false
    })

    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({ status: 'skipped' })
    expect(getUI().starNagCleanAgentRuns).toBeUndefined()
    expect(getUI().starNagAgentValueMomentAppVersion).toBe('1.5.0')
  })

  it('delivers the prepared card on showAgentValueMoment and consumes the moment', async () => {
    const { invoke, getUI } = createHarness({ onboardingSettled: true, starNagCleanAgentRuns: 2 })

    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({
      status: 'ready',
      mode: 'gh'
    })
    expect(getUI().starNagAgentValueMomentAppVersion).toBeUndefined()

    await invoke('star-nag:showAgentValueMoment', 1)
    expect(mocks.mainWin?.webContents.send).toHaveBeenCalledWith('star-nag:show', { mode: 'gh' })
    expect(getUI().starNagAgentValueMomentAppVersion).toBe('1.5.0')
  })

  it('returns busy rather than skipped when another star-nag evaluation is already running', async () => {
    const firstCheck = Promise.withResolvers<boolean | null>()
    mocks.checkOrcaStarred.mockReturnValueOnce(firstCheck.promise)
    const { invoke, getUI } = createHarness({ onboardingSettled: true, starNagCleanAgentRuns: 2 })

    const first = invoke('star-nag:agentValueMoment', 1)
    await expect(invoke('star-nag:agentValueMoment', 1)).resolves.toEqual({ status: 'busy' })
    expect(getUI().starNagAgentValueMomentAppVersion).toBeUndefined()

    firstCheck.resolve(false)
    await expect(first).resolves.toEqual({ status: 'ready', mode: 'gh' })
  })

  it('suppresses threshold prompts while onboarding has not settled', () => {
    const unsettled = createHarness({ onboardingSettled: false })
    const makeInput = (ui: Partial<PersistedUIState>) => {
      const storeDouble = {
        getUI: () => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: threshold check reads starNag* and onboardingSettled fields.
          return ui as PersistedUIState
        },
        updateUI: () => {}
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store double for threshold check.
      const store = storeDouble as unknown as Store
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal StatsCollector double for threshold check.
      const stats = { getTotalAgentsSpawned: () => 10 } as unknown as StatsCollector
      return {
        store,
        stats,
        total: 10,
        promptVisible: false,
        evaluating: false,
        isCooldownActive: () => false
      }
    }
    expect(shouldShowStarNagThresholdPrompt(makeInput(unsettled.getUI()))).toBe(false)
    expect(
      shouldShowStarNagThresholdPrompt(makeInput({ ...unsettled.getUI(), onboardingSettled: true }))
    ).toBe(true)
  })
})
