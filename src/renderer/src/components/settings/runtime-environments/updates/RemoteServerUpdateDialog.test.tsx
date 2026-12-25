// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { Fragment, StrictMode } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  type RemoteServerUpdateSupport
} from '../../../../../../shared/remote-runtime/host-catalog/remote-server-update'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import {
  createRemoteServerUpdatesSlice,
  type RemoteServerUpdateCheck
} from '@/store/slices/runtime-host-updates/remote-server-updates'
import type { UpdateCheckOptions } from '../../../../../../shared/updater/update-status-types'
import {
  RemoteServerUpdateDialog,
  getRemoteServerBatchState,
  openRemoteServerUpdateDialog
} from './RemoteServerUpdateDialog'
import { getRemoteServerManualUpdateHelp } from './RemoteServerUpdateStatus'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const server: RemoteServerUpdateEntry = {
  environmentId: 'env-1',
  name: 'build-box',
  phase: 'available',
  currentVersion: '1.4.270',
  targetVersion: '1.4.281',
  progress: null,
  runtimeId: null,
  liveTabCount: 1,
  liveLeafCount: 1,
  support: null,
  error: null
}

// A confirmation may only act on targets and live-session counts checked for the current opening:
// a check that settles after the dialog was closed and reopened belongs to the earlier opening.
it('ignores a check from an earlier opening after a close and reopen', async () => {
  const pending: ((check: RemoteServerUpdateCheck) => void)[] = []
  useAppStore.setState({
    remoteServerUpdates: new Map([[server.environmentId, server]]),
    remoteServerUpdatesCheckRevision: 0,
    remoteServerUpdateDialogOpen: true,
    refreshRemoteServerUpdates: () =>
      new Promise<RemoteServerUpdateCheck | undefined>((resolve) => pending.push(resolve))
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )
  expect(pending).toHaveLength(1)

  // Close and reopen in one batch while the first refresh is still in flight.
  act(() => {
    useAppStore.getState().setRemoteServerUpdateDialogOpen(false)
    useAppStore.getState().setRemoteServerUpdateDialogOpen(true)
  })
  expect(pending).toHaveLength(2)

  await act(async () => pending[0]({ revision: 0 }))
  const update = screen.getByRole('button', { name: 'Update server' })
  expect(update.hasAttribute('disabled')).toBe(true)

  await act(async () => pending[1]({ revision: 0 }))
  expect(update.hasAttribute('disabled')).toBe(false)
})

// A check from an earlier opening that settles late must not replace or fail the current
// opening's check.
it('keeps the current check when an earlier opening settles after it', async () => {
  const pending: ((check: RemoteServerUpdateCheck) => void)[] = []
  useAppStore.setState({
    remoteServerUpdates: new Map([[server.environmentId, server]]),
    remoteServerUpdatesCheckRevision: 0,
    remoteServerUpdateDialogOpen: true,
    refreshRemoteServerUpdates: () =>
      new Promise<RemoteServerUpdateCheck | undefined>((resolve) => pending.push(resolve))
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )
  act(() => {
    useAppStore.getState().setRemoteServerUpdateDialogOpen(false)
    useAppStore.getState().setRemoteServerUpdateDialogOpen(true)
  })
  expect(pending).toHaveLength(2)

  await act(async () => pending[1]({ revision: 0 }))
  const update = screen.getByRole('button', { name: 'Update server' })
  expect(update.hasAttribute('disabled')).toBe(false)

  await act(async () => pending[0]({ revision: 0 }))
  expect(update.hasAttribute('disabled')).toBe(false)
  expect(pending).toHaveLength(2)
})

/** The run code loads on first use; a fresh slice has not loaded it, whichever tests ran first. */
function unloadedUpdatesSlice() {
  return {
    ...createRemoteServerUpdatesSlice(useAppStore.setState, useAppStore.getState, useAppStore),
    setRuntimeEnvironments: () => {}
  }
}

function stubOneUpdatableServer() {
  const status = createCompatibleRuntimeStatusResponse()
  const support: RemoteServerUpdateSupport = {
    automatic: true,
    installMode: 'interactive',
    reason: 'available'
  }
  // Resolving on a later task, like real IPC, lets a re-check loop show up as a failure, not a hang.
  const list = vi.fn(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve([publicRuntimeEnvironment({ id: 'env-1' })]), 0)
      )
  )
  const getStatus = vi.fn().mockResolvedValue({
    ...status,
    result: {
      ...status.result,
      appVersion: '1.4.281',
      capabilities: [REMOTE_SERVER_UPDATE_CAPABILITY],
      remoteUpdateSupport: support
    }
  })
  vi.stubGlobal('api', {
    runtimeEnvironments: {
      list,
      getStatus,
      call: vi.fn().mockResolvedValue({ ok: true, result: { state: 'idle' } })
    },
    updater: { getVersion: vi.fn().mockResolvedValue('1.4.287') }
  })
  return list
}

// The store clears its checking flag before the dialog receives the check it returned. That gap
// must not look like a missing check, or the dialog re-checks forever and never enables Update.
// The app root renders in StrictMode, which runs the opening effect twice on mount.
it.each([
  ['', Fragment],
  [' under StrictMode', StrictMode]
])(
  'owns its first check with the real refresh lifecycle and checks only once%s',
  async (_, Root) => {
    vi.useFakeTimers()
    const list = stubOneUpdatableServer()
    useAppStore.setState({ ...unloadedUpdatesSlice(), remoteServerUpdateDialogOpen: true })
    render(
      <Root>
        <TooltipProvider>
          <RemoteServerUpdateDialog />
        </TooltipProvider>
      </Root>
    )

    // The check code loads on first use; let that import land before driving the fake clock.
    await act(() => vi.dynamicImportSettled())
    // Run well past the first check settling: a loop that restarts after it would show up here.
    await act(() => vi.advanceTimersByTimeAsync(50))
    const update = screen.getByRole('button', { name: 'Update server' })
    expect(update.hasAttribute('disabled')).toBe(false)
    expect(list).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().remoteServerUpdatesCheckRevision).toBe(1)
  }
)

// The run code loads on first use, so a passive check queued ahead of this opening's own makes the
// store skip the dialog's. The dialog must check for itself once the passive one ends.
it('runs its own check after a queued passive check makes the store skip it', async () => {
  vi.useFakeTimers()
  const list = stubOneUpdatableServer()
  useAppStore.setState({ ...unloadedUpdatesSlice(), remoteServerUpdateDialogOpen: true })
  void useAppStore.getState().refreshRemoteServerUpdates()
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )

  await act(() => vi.dynamicImportSettled())
  await act(() => vi.advanceTimersByTimeAsync(50))
  const update = screen.getByRole('button', { name: 'Update server' })
  expect(update.hasAttribute('disabled')).toBe(false)
  expect(list).toHaveBeenCalledTimes(2)
})

// A refresh that settles without a check (as the component fixtures stub it) must not re-arm the
// opening's check, or the dialog refreshes in a loop.
it('refreshes once when a refresh settles without a check', async () => {
  vi.useFakeTimers()
  const refresh = vi.fn(
    () =>
      new Promise<RemoteServerUpdateCheck | undefined>((resolve) =>
        setTimeout(() => resolve(undefined), 0)
      )
  )
  useAppStore.setState({
    remoteServerUpdates: new Map([[server.environmentId, server]]),
    remoteServerUpdateDialogOpen: true,
    refreshRemoteServerUpdates: refresh
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )
  await act(() => vi.advanceTimersByTimeAsync(50))
  expect(refresh).toHaveBeenCalledTimes(1)
})

// A modifier-click Check picks a release track; every check that opening runs must keep it.
it('checks on the release track its opening was started with', async () => {
  const calls: (UpdateCheckOptions | undefined)[] = []
  const pending: ((check: RemoteServerUpdateCheck) => void)[] = []
  useAppStore.setState({
    remoteServerUpdates: new Map([[server.environmentId, server]]),
    remoteServerUpdatesCheckRevision: 0,
    refreshRemoteServerUpdates: (options) => {
      calls.push(options)
      return new Promise<RemoteServerUpdateCheck | undefined>((resolve) => pending.push(resolve))
    }
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )
  act(() => openRemoteServerUpdateDialog(() => null, { includePrerelease: true }))
  expect(calls).toEqual([{ includePrerelease: true }])

  // Another check moved the revision on, so the dialog checks again, on the same track.
  await act(async () => pending[0]({ revision: 0 }))
  act(() => useAppStore.setState({ remoteServerUpdatesCheckRevision: 1 }))
  expect(calls).toEqual([{ includePrerelease: true }, { includePrerelease: true }])
})

// A row held for terminals leaves Update all's count; Update all and the restart warning stay
// while another row can still be batch updated, and hide once none can.
it('keeps Update all and the restart warning while a held row sits beside an updatable one', () => {
  const held: RemoteServerUpdateEntry = {
    ...server,
    updateAnyway: { incumbentVersion: '1.4.270' }
  }
  const other: RemoteServerUpdateEntry = {
    ...server,
    environmentId: 'env-2',
    name: 'ci-runner',
    liveTabCount: 0,
    liveLeafCount: 0
  }
  const mixed = getRemoteServerBatchState([held, other])
  expect(mixed.eligible.map((entry) => entry.environmentId)).toEqual(['env-2'])
  expect(mixed.showUpdateAll).toBe(true)
  expect(mixed.showRestartWarning).toBe(true)
  expect([mixed.liveTabCount, mixed.liveLeafCount]).toEqual([1, 1])

  const onlyHeld = getRemoteServerBatchState([held, { ...other, phase: 'updated' }])
  expect(onlyHeld.eligible).toEqual([])
  expect(onlyHeld.showUpdateAll).toBe(false)
  expect(onlyHeld.showRestartWarning).toBe(false)
})

it('shows the one-time manual update tip only for old Linux orcad servers', () => {
  const manualEntry = (overrides: Partial<RemoteServerUpdateEntry>): RemoteServerUpdateEntry => ({
    ...server,
    phase: 'manual',
    ...overrides
  })

  // Old Linux orcad (too old to have remote updater): shows the plain one-time manual update tip.
  expect(
    getRemoteServerManualUpdateHelp(
      manualEntry({
        isLinuxOrcad: true,
        support: {
          installMode: 'unsupported-headless-serve',
          automatic: false,
          reason: 'updater-unavailable'
        }
      })
    )
  ).toBe(
    "This server is on an older version that doesn't support cross-machine updates. Update it once on the server itself, then you can update it from here."
  )

  // Supervised-but-ineligible Linux orcad (arm64, Bun, AppImage): keeps Node server copy, no tip, no apt/dnf, no "Remote updates are off:".
  const manualOnlyText = getRemoteServerManualUpdateHelp(
    manualEntry({
      isLinuxOrcad: true,
      support: {
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'updater-unavailable',
        manualOnly: true
      }
    })
  )
  expect(manualOnlyText).toBe(
    'Install the newer Orca release on the server, then restart orca serve.'
  )
  expect(manualOnlyText).not.toContain('Remote updates are off')
  expect(manualOnlyText).not.toContain('apt or dnf')

  // Unsupervised Linux orcad: keeps headless serve copy, no tip, no "Remote updates are off:".
  const unsupText = getRemoteServerManualUpdateHelp(
    manualEntry({
      isLinuxOrcad: true,
      support: {
        installMode: 'unsupported-headless-serve',
        automatic: false,
        reason: 'manual-service-update-required'
      }
    })
  )
  expect(unsupText).toContain('without an update supervisor')
  expect(unsupText).not.toContain('Remote updates are off')

  // Electron server whose updater has not started: keeps Electron copy, no tip.
  const electronText = getRemoteServerManualUpdateHelp(
    manualEntry({
      isLinuxOrcad: false,
      support: {
        installMode: 'interactive',
        automatic: false,
        reason: 'updater-unavailable'
      }
    })
  )
  expect(electronText).toContain('has not started its updater')
  expect(electronText).not.toContain('Remote updates are off')

  // System package (deb/rpm): keeps system package copy without prefix.
  const pkgText = getRemoteServerManualUpdateHelp(
    manualEntry({
      isLinuxOrcad: false,
      support: {
        installMode: 'interactive',
        automatic: false,
        reason: 'manual-service-update-required'
      }
    })
  )
  expect(pkgText).toContain('apt or dnf')
  expect(pkgText).not.toContain('Remote updates are off')

  // Legacy server with null support: keeps legacy copy, no tip.
  expect(getRemoteServerManualUpdateHelp(manualEntry({ isLinuxOrcad: true, support: null }))).toBe(
    'Update Orca on the server host.'
  )
})
