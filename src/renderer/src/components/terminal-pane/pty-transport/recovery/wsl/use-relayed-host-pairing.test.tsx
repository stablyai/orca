// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { RuntimeHostStatusSnapshot } from '../../../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { useRelayedHostPairing } from './use-relayed-host-pairing'
import { useRetryPanesWhenWslHostReturns } from './use-wsl-host-return-retry'

const relayedHost = 'relayed-wsl:windows:wsl%3AUbuntu'

function computerAnswers(snapshot: Partial<RuntimeHostStatusSnapshot>): void {
  useAppStore.getState().setRuntimeEnvironmentStatus('windows', {
    status: null,
    checkedAt: 1,
    snapshot: {
      environmentId: 'windows',
      pairingRevision: 1,
      sequence: 1,
      checkedAt: 1,
      status: null,
      verification: 'checking',
      transport: 'unknown',
      ...snapshot
    }
  })
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
})
afterEach(cleanup)

it('retries the panes of a WSL host once its computer, which revoked access, accepts this one again', () => {
  const retryRecovery = vi.fn(() => true)
  const panes = {
    current: new Map([[1, { retryRecovery, getRuntimeEnvironmentId: () => relayedHost }]])
  }
  computerAnswers({ verification: 'blocked', blockedReason: 'access-revoked' })
  renderHook(() => {
    const { state, refused } = useRelayedHostPairing(relayedHost)
    useRetryPanesWhenWslHostReturns(relayedHost, state, refused, panes)
  })
  act(() => computerAnswers({ verification: 'checking' }))
  expect(retryRecovery).not.toHaveBeenCalled()
  act(() => computerAnswers({ verification: 'verified' }))
  // No argument: an automatic retry, which never starts a stopped host.
  expect(retryRecovery.mock.calls).toEqual([[]])
})
