import { beforeEach, describe, expect, it, vi } from 'vitest'

const { blockedWslDistroForExecMock, syncWslConfigMock, getWslHomeAsyncMock } = vi.hoisted(() => ({
  blockedWslDistroForExecMock: vi.fn(async () => false),
  syncWslConfigMock: vi.fn(async () => {}),
  getWslHomeAsyncMock: vi.fn(async () => String.raw`\\wsl.localhost\Ubuntu\home\alice`)
}))

vi.mock('../../../wsl/discovery/wsl-background-exec-gate', () => ({
  blockedWslDistroForExec: blockedWslDistroForExecMock
}))

vi.mock('../../../wsl/discovery/distro-catalog', () => ({
  getWslHomeAsync: getWslHomeAsyncMock
}))

vi.mock('../wsl/wsl-launch-config-sync', () => ({
  syncWslConfigAndGlobalInstructionsForLaunch: syncWslConfigMock
}))

import { LaunchHomePreparation } from './launch-home-preparation'

describe('LaunchHomePreparation.prepareWithHistory (WSL)', () => {
  beforeEach(() => {
    blockedWslDistroForExecMock.mockClear()
    syncWslConfigMock.mockClear()
    getWslHomeAsyncMock.mockClear()
  })

  it('re-prepares and returns the newly selected WSL home when selection switches during async prep', async () => {
    let selectedHome = '/home/alice/.orca/codex/acct-a'
    const firstDrain = Promise.withResolvers<void>()
    let drainCalls = 0
    const preparedHomes: (string | null)[] = []

    const prep = new LaunchHomePreparation({
      store: { getSettings: vi.fn() },
      layout: { getRuntimeHomePath: vi.fn() },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL prepareWithHistory never accesses host selection or host history.
      selection: {} as ConstructorParameters<typeof LaunchHomePreparation>[0]['selection'],
      selectionSync: { sync: vi.fn() },
      launchHomes: { resolveLaunchHomeAsync: vi.fn() },
      managedHomes: { prepare: vi.fn() },
      mirrorUpkeep: {
        copyLoginIntoEmptySystemHome: vi.fn(),
        reconcileForRetainedPanes: vi.fn()
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL prepareWithHistory never accesses host selection or host history.
      history: {} as ConstructorParameters<typeof LaunchHomePreparation>[0]['history'],
      historyPasses: {
        isPreparedForLaunch: vi.fn(),
        reportMoves: vi.fn()
      },
      sessionMigration: { recordLaunch: vi.fn() },
      wslHomes: {
        getSelectedHomePath: vi.fn(() => selectedHome)
      },
      wslHistory: {
        prepare: vi.fn(async (_target, homePath) => {
          preparedHomes.push(homePath)
        })
      },
      legacyWslDrains: {
        start: vi.fn(async () => {
          drainCalls += 1
          if (drainCalls === 1) {
            await firstDrain.promise
          }
        })
      }
    })

    const promise = prep.prepareWithHistory({ runtime: 'wsl', wslDistro: 'Ubuntu' })
    await vi.waitFor(() => expect(drainCalls).toBe(1))
    selectedHome = '/home/alice/.orca/codex/acct-b'
    firstDrain.resolve()

    const resolvedHome = await promise
    expect(resolvedHome).toBe('/home/alice/.orca/codex/acct-b')
    expect(preparedHomes).toEqual([
      '/home/alice/.orca/codex/acct-a',
      '/home/alice/.orca/codex/acct-b'
    ])
    expect(syncWslConfigMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtime: 'wsl', wslDistro: 'Ubuntu' }),
      '/home/alice/.orca/codex/acct-b',
      true
    )
  })

  it('rejects with a fenced launch error when WSL selection keeps changing past retries', async () => {
    let step = 0
    const prep = new LaunchHomePreparation({
      store: { getSettings: vi.fn() },
      layout: { getRuntimeHomePath: vi.fn() },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL prepareWithHistory never accesses host selection or host history.
      selection: {} as ConstructorParameters<typeof LaunchHomePreparation>[0]['selection'],
      selectionSync: { sync: vi.fn() },
      launchHomes: { resolveLaunchHomeAsync: vi.fn() },
      managedHomes: { prepare: vi.fn() },
      mirrorUpkeep: {
        copyLoginIntoEmptySystemHome: vi.fn(),
        reconcileForRetainedPanes: vi.fn()
      },
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WSL prepareWithHistory never accesses host selection or host history.
      history: {} as ConstructorParameters<typeof LaunchHomePreparation>[0]['history'],
      historyPasses: {
        isPreparedForLaunch: vi.fn(),
        reportMoves: vi.fn()
      },
      sessionMigration: { recordLaunch: vi.fn() },
      wslHomes: {
        getSelectedHomePath: vi.fn(() => `/home/alice/.orca/codex/acct-${step}`)
      },
      wslHistory: {
        prepare: vi.fn(async () => {
          step += 1
        })
      },
      legacyWslDrains: {
        start: vi.fn(async () => {})
      }
    })

    await expect(prep.prepareWithHistory({ runtime: 'wsl', wslDistro: 'Ubuntu' })).rejects.toThrow(
      'the account changed before a replayed start launched'
    )
  })
})
