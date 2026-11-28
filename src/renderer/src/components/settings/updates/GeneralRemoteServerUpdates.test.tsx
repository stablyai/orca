// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type {
  RemoteServerUpdateEntry,
  RemoteServerUpdatePhase
} from '../../../../../shared/remote-runtime/host-updates/remote-server-update-coordinator'
import { GeneralRemoteServerUpdates } from './GeneralRemoteServerUpdates'

function entry(
  name: string,
  phase: RemoteServerUpdatePhase,
  overrides: Partial<RemoteServerUpdateEntry> = {}
): RemoteServerUpdateEntry {
  return {
    environmentId: name,
    name,
    phase,
    currentVersion: '1.4.280',
    targetVersion: '1.4.280',
    progress: null,
    runtimeId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    support: null,
    error: null,
    clientVersion: '1.4.280',
    ...overrides
  }
}

// The store is shared by every test file in this runner; put back what each case changed.
const initialStoreState = useAppStore.getState()
afterEach(() => {
  cleanup()
  useAppStore.setState(initialStoreState, true)
})

it('counts offers, held releases and parity apart, and only checked servers as up to date', () => {
  const entries = [
    entry('current', 'current'),
    entry('parity', 'unverified'),
    entry('older', 'unverified', { currentVersion: '1.4.261' }),
    entry('offered', 'available', { currentVersion: '1.4.261', targetVersion: '1.4.279' }),
    entry('held', 'unverified', {
      hostReport: { kind: 'held', version: '1.4.281', availableAt: '2026-12-02T12:00:00.000Z' }
    }),
    entry('updated', 'updated', { currentVersion: '1.4.290' })
  ]
  useAppStore.setState({
    remoteServerUpdates: new Map(entries.map((item) => [item.environmentId, item]))
  })

  render(<GeneralRemoteServerUpdates />)

  const summary = screen.getByText(/6 paired servers/).textContent ?? ''
  expect(summary).toContain('1 ready to update')
  expect(summary).toContain('1 up to date')
  expect(summary).toContain('2 older than this app')
  expect(summary).toContain('2 matching this app')
  expect(summary).toContain('1 newer than this app')
  expect(summary).toContain('1 with a held release')
})
