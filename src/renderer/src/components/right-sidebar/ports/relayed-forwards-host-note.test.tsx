// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { runtimeEnvironmentStatusFromSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import { RelayedForwardsHostNote } from './relayed-forwards-host-note'

const HOST = 'relayed-wsl:windows:wsl%3AUbuntu'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: contact reads only that an answer exists.
const answer = { runtimeId: 'windows-runtime' } as RuntimeStatus

function machineStatus(verification: 'verified' | 'unavailable') {
  return runtimeEnvironmentStatusFromSnapshot({
    environmentId: 'windows',
    pairingRevision: 0,
    sequence: 1,
    checkedAt: 1,
    status: verification === 'verified' ? answer : null,
    verification,
    transport: verification === 'verified' ? 'ready' : 'disconnected'
  })
}

function listHost(patch: Partial<RelayedWslHostView> = {}): void {
  setRelayedWslHosts([
    {
      environmentId: HOST,
      pairedEnvironmentId: 'windows',
      pairedName: 'Windows PC',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'ready',
      ...patch
    }
  ])
}

function machine(verification: 'verified' | 'unavailable'): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the note reads only the machine's entry.
    runtimeStatusByEnvironmentId: new Map([
      ['windows', machineStatus(verification)]
    ]) as unknown as AppState['runtimeStatusByEnvironmentId']
  })
}

function forwardsListed(count: number, environmentId = HOST): void {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the note reads only how many there are.
    portForwardsByConnection: {
      [environmentId]: Array.from({ length: count }, (_, index) => ({ id: `f${index}` }))
    } as unknown as AppState['portForwardsByConnection']
  })
}

beforeEach(() => {
  listHost()
  forwardsListed(1)
})
afterEach(() => {
  cleanup()
  setRelayedWslHosts([])
})

it('says the machine is offline and that its forwards come back on their own', () => {
  machine('unavailable')
  render(<RelayedForwardsHostNote environmentId={HOST} />)
  expect(screen.getByRole('status').textContent).toBe(
    'Windows PC is offline. These forwards work again once it reconnects.'
  )
})

it('says where to start a stopped host', () => {
  machine('verified')
  listHost({ stopped: true })
  render(<RelayedForwardsHostNote environmentId={HOST} />)
  expect(screen.getByRole('status').textContent).toBe(
    'Ubuntu is stopped. Start it on Windows PC to use these forwards.'
  )
})

it('says how to wake a host its machine stopped idle, without waking it', () => {
  machine('verified')
  listHost({ idle: true })
  render(<RelayedForwardsHostNote environmentId={HOST} />)
  expect(screen.getByRole('status').textContent).toBe(
    "Ubuntu is asleep. These forwards work again once it's woken: open a terminal on it to wake it."
  )
  expect(screen.queryByRole('button')).toBeNull()
})

it('says where to update an out-of-date host', () => {
  machine('verified')
  listHost({ needsUpdate: true })
  render(<RelayedForwardsHostNote environmentId={HOST} />)
  expect(screen.getByRole('status').textContent).toBe(
    'Ubuntu needs an update on Windows PC before these forwards work.'
  )
})

it('says nothing with no forward listed, even with the machine offline', () => {
  machine('unavailable')
  forwardsListed(0)
  render(<RelayedForwardsHostNote environmentId={HOST} />)
  expect(screen.queryByRole('status')).toBeNull()
})

it('says nothing while the machine is up and the host runs', () => {
  machine('verified')
  render(<RelayedForwardsHostNote environmentId={HOST} />)
  expect(screen.queryByRole('status')).toBeNull()
})

it('says nothing for a server paired directly', () => {
  // Offline, with a forward listed: the note is only for hosts relayed through a machine.
  machine('unavailable')
  forwardsListed(1, 'windows')
  render(<RelayedForwardsHostNote environmentId="windows" />)
  expect(screen.queryByRole('status')).toBeNull()
})
