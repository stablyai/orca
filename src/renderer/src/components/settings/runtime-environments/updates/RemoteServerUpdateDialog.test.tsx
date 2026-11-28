// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { RemoteServerUpdateEntry } from '../../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { RemoteServerUpdateDialog } from './RemoteServerUpdateDialog'

function entry(name: string, overrides: Partial<RemoteServerUpdateEntry>): RemoteServerUpdateEntry {
  return {
    environmentId: name,
    name,
    phase: 'current',
    currentVersion: '1.4.261',
    targetVersion: '1.4.280',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: { installMode: 'interactive', automatic: true, reason: 'available' },
    error: null,
    clientVersion: '1.4.280',
    ...overrides
  }
}

function showDialog(entries: RemoteServerUpdateEntry[]): void {
  useAppStore.setState({
    remoteServerUpdateDialogOpen: true,
    remoteServerUpdates: new Map(entries.map((item) => [item.environmentId, item])),
    remoteServerUpdatesChecking: false,
    remoteServerUpdatesRunning: false,
    // Opening the dialog refreshes against real servers; keep these entries.
    refreshRemoteServerUpdates: async () => {}
  })
  render(<RemoteServerUpdateDialog />)
}

// The store is shared by every test file in this runner; put back what each case changed.
const initialStoreState = useAppStore.getState()
beforeEach(() => {
  useAppStore.setState({ remoteServerUpdates: new Map() })
})
afterEach(() => {
  cleanup()
  useAppStore.setState(initialStoreState, true)
})

it('shows an unchecked older server as older than this app, with a check and no update', () => {
  showDialog([entry('unchecked', { phase: 'unverified', targetVersion: null })])

  expect(screen.getByText('Older than this app')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Check for updates' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Update server' })).toBeNull()
  expect(screen.queryByText('Up to date')).toBeNull()
  expect(screen.queryByText('Update available')).toBeNull()
})

it('names a held release and its eligibility date exactly as the server reported them', () => {
  showDialog([
    entry('held', {
      phase: 'unverified',
      currentVersion: '1.4.280',
      targetVersion: null,
      hostReport: { kind: 'held', version: '1.4.281', availableAt: '2026-12-02T12:00:00.000Z' }
    })
  ])

  expect(screen.getByText('Matches this app')).toBeTruthy()
  expect(
    screen.getByText(/This server’s update delay holds Orca 1\.4\.281\. It becomes eligible on /)
  ).toBeTruthy()
  expect(screen.queryByText(/All .*up to date/i)).toBeNull()
})

it('says the server updater did not offer this version, with no update or retry', () => {
  showDialog([
    entry('quiet', {
      phase: 'unverified',
      targetVersion: null,
      hostReport: { kind: 'none', channel: 'stable', coversClient: true }
    })
  ])

  expect(
    screen.getByText('The server updater did not offer the requested Orca version.')
  ).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Update server' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})

it('offers to install a download the server holds', () => {
  showDialog([
    entry('downloaded', {
      phase: 'available',
      targetVersion: '1.4.281',
      hostReport: { kind: 'offer', state: 'downloaded', version: '1.4.281' }
    })
  ])

  expect(screen.getByText('Version 1.4.281 is ready to install.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Update server' })).toBeTruthy()
})

it('reports a policy refusal as the server worded it, without a retry', () => {
  showDialog([
    entry('team', {
      phase: 'unverified',
      targetVersion: null,
      hostReport: { kind: 'refused', message: 'Your team manages Orca updates.' }
    })
  ])

  expect(screen.getByText('Your team manages Orca updates.')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
})

it('says all servers are up to date only when each one was checked', () => {
  showDialog([
    entry('current', { phase: 'current', currentVersion: '1.4.280' }),
    entry('parity', {
      phase: 'unverified',
      currentVersion: '1.4.280',
      targetVersion: null,
      support: {
        installMode: 'interactive',
        automatic: false,
        reason: 'manual-service-update-required'
      }
    })
  ])

  expect(screen.getByText('Up to date')).toBeTruthy()
  expect(screen.getByText('Matches this app')).toBeTruthy()
  expect(screen.queryByText('All servers are up to date.')).toBeNull()
})

it('sets a verified "Up to date" apart from the neutral parity badges', () => {
  showDialog([
    entry('current', { phase: 'current', currentVersion: '1.4.280' }),
    entry('older', { phase: 'unverified', targetVersion: null })
  ])

  const variantOf = (label: string): string | null =>
    screen.getByText(label).closest('[data-slot="badge"]')?.getAttribute('data-variant') ?? null
  expect(variantOf('Up to date')).toBe('success')
  expect(variantOf('Older than this app')).toBe('outline')
})

it('says "Not checked yet" only for a self-updating server that was compared, never checked', () => {
  showDialog([
    entry('unchecked', { phase: 'unverified', currentVersion: '1.4.280', targetVersion: null }),
    entry('checked-other-channel', {
      phase: 'unverified',
      currentVersion: '1.4.280',
      targetVersion: null,
      hostReport: { kind: 'none', channel: 'perf', coversClient: false }
    }),
    entry('manual', {
      phase: 'unverified',
      currentVersion: '1.4.280',
      targetVersion: null,
      support: {
        installMode: 'interactive',
        automatic: false,
        reason: 'manual-service-update-required'
      }
    })
  ])

  expect(screen.getAllByText('Not checked yet.')).toHaveLength(1)
  expect(screen.getByText('No update offered when checked for perf builds.')).toBeTruthy()
})

it('drops the version line a "Version unavailable" badge already states, but keeps it when offline', () => {
  showDialog([
    entry('unknown', { phase: 'unverified', currentVersion: null, targetVersion: null }),
    entry('offline', { phase: 'offline', currentVersion: null, targetVersion: null })
  ])

  // One from the unknown row's badge, one from the offline row's version line.
  expect(screen.getAllByText('Version unavailable')).toHaveLength(2)
  expect(screen.getByText('Offline')).toBeTruthy()
})
