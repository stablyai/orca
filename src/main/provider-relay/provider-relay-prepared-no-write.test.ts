import { expect, it } from 'vitest'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import {
  preparedRelayNoWrite,
  assertPreparedRelayDisconnected
} from './provider-relay-prepared-no-write'

it('requires the same disconnected generation and rechecks proof after the wait', async () => {
  let connected = true
  let generation = 7
  let currentRoute = true
  const fakeClient = {
    getDaemonIdentity: () => (connected ? { launchNonce: 'original' } : null),
    getAuthenticatedConnectionGeneration: () => (connected ? generation : null),
    getLastHelloDaemonIdentity: () => ({ launchNonce: 'original' }),
    getLastAuthenticatedConnectionGeneration: () => generation,
    isConnected: () => connected
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the proof helper reads only the five client methods supplied here
  const client = fakeClient as unknown as DaemonClient
  const check = {
    client,
    latest: client,
    instance: 'original',
    generation: 7,
    current: async () => client,
    currentRoute: () => currentRoute,
    restarting: () => false
  }
  expect(preparedRelayNoWrite(check)).toBeNull()
  connected = false
  expect(await preparedRelayNoWrite({ ...check, latest: null })).toBe('no-control-socket')
  assertPreparedRelayDisconnected(check)
  generation++
  expect(() => assertPreparedRelayDisconnected(check)).toThrow('Terminal service changed')
  await expect(preparedRelayNoWrite({ ...check, latest: null })).rejects.toThrow(
    'Terminal service changed'
  )
  generation = 7
  const waiting = preparedRelayNoWrite({
    ...check,
    latest: null,
    current: async () => {
      currentRoute = false
      return client
    }
  })
  await expect(waiting).rejects.toThrow('Terminal service changed')
  currentRoute = true
  await expect(
    preparedRelayNoWrite({
      ...check,
      latest: null,
      fence: { instance: 'original', deadlineAtMs: 0 }
    })
  ).rejects.toThrow('Terminal service changed')
})
