import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as WslCodexHomePaths from '../wsl/wsl-codex-home-paths'

const {
  blockedWslDistroForExecMock,
  syncWslConfigMock,
  getWslHomeAsyncMock,
  getWslSystemCodexHomePathMock
} = vi.hoisted(() => ({
  blockedWslDistroForExecMock: vi.fn(async () => false),
  syncWslConfigMock: vi.fn(async () => {}),
  getWslHomeAsyncMock: vi.fn(async () => String.raw`\\wsl.localhost\Ubuntu\home\alice`),
  getWslSystemCodexHomePathMock: vi.fn<() => string | null>(() => null)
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

vi.mock('../wsl/wsl-codex-home-paths', async (importOriginal) => {
  const actual = await importOriginal<typeof WslCodexHomePaths>()
  return {
    ...actual,
    getWslSystemCodexHomePath: getWslSystemCodexHomePathMock
  }
})

import type { CodexAccountSelectionTarget } from '#shared/agent-accounts/codex/codex-selection-lane'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { isCodexGlobalInstructionsOverrideError } from '../../../codex/configuration/homes/codex-global-instructions-override'
import { HostAccountHistory } from './host-account-history'
import { HostAccountSelection } from './host-account-selection'
import { LaunchHomePreparation } from './launch-home-preparation'

describe('LaunchHomePreparation.prepareWithHistory (WSL)', () => {
  beforeEach(() => {
    blockedWslDistroForExecMock.mockClear()
    syncWslConfigMock.mockClear()
    getWslHomeAsyncMock.mockClear()
    getWslSystemCodexHomePathMock.mockReset()
    getWslSystemCodexHomePathMock.mockReturnValue(null)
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

  it('rejects strict WSL Codex launches when WSL global home discovery returns null, while allowing non-Codex and default launches', async () => {
    let requireOverride = true
    const getSettings = vi.fn(() => ({
      ...getDefaultSettings('/tmp'),
      codexRequireGlobalInstructionsOverride: requireOverride
    }))
    const selection = new HostAccountSelection(
      { getSettings, updateSettings: vi.fn() },
      { getManagedAccountsRoot: vi.fn() },
      { releaseSelfContainedAccount: vi.fn() }
    )
    const history = new HostAccountHistory({ getSettings }, selection, {
      run: vi.fn(),
      runAll: vi.fn(),
      importHistory: vi.fn()
    })
    const prep = new LaunchHomePreparation({
      store: { getSettings },
      layout: { getRuntimeHomePath: vi.fn() },
      selection,
      selectionSync: { sync: vi.fn() },
      launchHomes: { resolveLaunchHomeAsync: vi.fn() },
      managedHomes: { prepare: vi.fn() },
      mirrorUpkeep: {
        copyLoginIntoEmptySystemHome: vi.fn(),
        reconcileForRetainedPanes: vi.fn()
      },
      history,
      historyPasses: {
        isPreparedForLaunch: vi.fn(),
        reportMoves: vi.fn()
      },
      sessionMigration: { recordLaunch: vi.fn() },
      wslHomes: {
        getSelectedHomePath: vi.fn(
          () =>
            String.raw`\\wsl.localhost\Ubuntu\home\alice\.local\share\orca\codex-accounts\a\home`
        )
      },
      wslHistory: { prepare: vi.fn(async () => {}) },
      legacyWslDrains: { start: vi.fn(async () => {}) }
    })

    const wslTarget: CodexAccountSelectionTarget = { runtime: 'wsl', wslDistro: 'Ubuntu' }
    await expect(
      prep.prepareWithHistory(wslTarget, undefined, { launchesCodex: true })
    ).rejects.toSatisfy(
      (error: unknown) =>
        isCodexGlobalInstructionsOverrideError(error) && error.reason === 'missing-global-override'
    )

    await expect(
      prep.prepareWithHistory(wslTarget, undefined, { launchesCodex: false })
    ).resolves.toBe(
      String.raw`\\wsl.localhost\Ubuntu\home\alice\.local\share\orca\codex-accounts\a\home`
    )

    requireOverride = false
    await expect(
      prep.prepareWithHistory(wslTarget, undefined, { launchesCodex: true })
    ).resolves.toBe(
      String.raw`\\wsl.localhost\Ubuntu\home\alice\.local\share\orca\codex-accounts\a\home`
    )
  })
})
