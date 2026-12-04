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
import type { RemoteServerUpdateCheck } from '@/store/slices/runtime-host-updates/remote-server-updates'
import { RemoteServerUpdateDialog } from './RemoteServerUpdateDialog'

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
    // Admits every list as is, without the catalog's side effects; admission order has its own tests.
    useAppStore.setState({
      setRuntimeEnvironments: (environments) => {
        useAppStore.setState({ runtimeEnvironments: [...environments] })
        return true
      },
      remoteServerUpdateDialogOpen: true
    })
    render(
      <Root>
        <TooltipProvider>
          <RemoteServerUpdateDialog />
        </TooltipProvider>
      </Root>
    )

    // Run well past the first check settling: a loop that restarts after it would show up here.
    await act(() => vi.advanceTimersByTimeAsync(50))
    const update = screen.getByRole('button', { name: 'Update server' })
    expect(update.hasAttribute('disabled')).toBe(false)
    expect(list).toHaveBeenCalledTimes(1)
    expect(useAppStore.getState().remoteServerUpdatesCheckRevision).toBe(1)
  }
)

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

// A refresh that settles with no check must not leave the opening waiting forever with every
// Update disabled: it reads as a failed check, so Retry shows and runs a fresh one.
it('offers Retry when its refresh settles without a check', async () => {
  const pending: ((check: RemoteServerUpdateCheck | undefined) => void)[] = []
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
  await act(async () => pending[0](undefined))
  expect(screen.getByText('Could not check paired servers.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Update server' }).hasAttribute('disabled')).toBe(true)
  expect(pending).toHaveLength(1)

  await act(async () => screen.getByRole('button', { name: 'Retry' }).click())
  expect(pending).toHaveLength(2)
  await act(async () => pending[1]({ revision: 0 }))
  expect(screen.queryByText('Could not check paired servers.')).toBeNull()
  expect(screen.getByRole('button', { name: 'Update server' }).hasAttribute('disabled')).toBe(false)
})

// Retry re-attempts the failed target. A kept diagnostic whose fresh offer is another build
// installs that offer, so its action reads Update.
it('labels the action Update when a kept failure now installs a different build', async () => {
  const automatic = { installMode: 'interactive', automatic: true, reason: 'available' } as const
  const keptDiagnostic: RemoteServerUpdateEntry = {
    ...server,
    phase: 'failed',
    support: automatic,
    error: 'Download failed',
    failedTargetVersion: '1.5.0-rc.1'
  }
  const sameTarget: RemoteServerUpdateEntry = {
    ...server,
    environmentId: 'env-2',
    name: 'staging',
    phase: 'failed',
    support: automatic,
    error: 'Download failed'
  }
  useAppStore.setState({
    remoteServerUpdates: new Map([
      [keptDiagnostic.environmentId, keptDiagnostic],
      [sameTarget.environmentId, sameTarget]
    ]),
    remoteServerUpdatesCheckRevision: 0,
    remoteServerUpdateDialogOpen: true,
    refreshRemoteServerUpdates: async () => ({ revision: 0 })
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )
  await act(async () => {})
  expect(screen.getAllByRole('button', { name: 'Update server' })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1)
})

// Joining a pass that checked only some servers must not authorize the whole list: the dialog runs
// one full pass of its own, and offers Retry if even that misses a listed server.
it.each([
  ['adopts its own full pass after joining a scoped one', ['env-1', 'env-2'], false],
  ['offers Retry when its own full pass still misses a server', ['env-1'], true]
] as const)('%s', async (_, followUpIds, expectRetry) => {
  const second: RemoteServerUpdateEntry = { ...server, environmentId: 'env-2', name: 'staging' }
  const calls: unknown[] = []
  const pending: ((check: RemoteServerUpdateCheck) => void)[] = []
  useAppStore.setState({
    remoteServerUpdates: new Map([
      [server.environmentId, server],
      [second.environmentId, second]
    ]),
    remoteServerUpdatesCheckRevision: 0,
    remoteServerUpdateDialogOpen: true,
    refreshRemoteServerUpdates: (_options, mode) => {
      calls.push(mode)
      return new Promise<RemoteServerUpdateCheck | undefined>((resolve) => pending.push(resolve))
    }
  })
  render(
    <TooltipProvider>
      <RemoteServerUpdateDialog />
    </TooltipProvider>
  )
  expect(calls).toEqual([{ joinInFlight: 'full' }])

  await act(async () =>
    pending[0]({ revision: 0, fullInventory: false, checkedEnvironmentIds: ['env-1'] })
  )
  for (const button of screen.getAllByRole('button', { name: 'Update server' })) {
    expect(button.hasAttribute('disabled')).toBe(true)
  }
  expect(calls).toEqual([{ joinInFlight: 'full' }, undefined])

  await act(async () =>
    pending[1]({
      revision: 0,
      fullInventory: followUpIds.length === 2,
      checkedEnvironmentIds: [...followUpIds]
    })
  )
  for (const button of screen.getAllByRole('button', { name: 'Update server' })) {
    expect(button.hasAttribute('disabled')).toBe(expectRetry)
  }
  expect(screen.queryByText('Could not check paired servers.') !== null).toBe(expectRetry)
  expect(calls).toHaveLength(2)
})
