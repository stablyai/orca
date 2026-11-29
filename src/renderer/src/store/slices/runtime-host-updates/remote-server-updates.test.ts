// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '../../testing/app-store-test-fixture'
import {
  AUTOMATIC_SUPPORT,
  stubRemoteServerApi,
  type FakeRemoteServer
} from './remote-server-updates-test-fixture'

const held = { kind: 'held', version: '1.4.281', availableAt: '2026-12-02T00:00:00.000Z' }

function server(fields: Partial<FakeRemoteServer> = {}): FakeRemoteServer {
  return {
    id: 'env-1',
    appVersion: '1.4.280',
    runtimeId: 'runtime-1',
    support: AUTOMATIC_SUPPORT,
    updater: [],
    ...fields
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('remote server rows through the store', () => {
  it('opening the list compares versions only and never checks', async () => {
    const checks = stubRemoteServerApi([server()], '1.4.280')
    const store = createTestStore()

    await store.getState().refreshRemoteServerUpdates()

    expect(store.getState().remoteServerUpdates.get('env-1')).toMatchObject({
      phase: 'unverified',
      hostReport: null
    })
    expect(checks).not.toHaveBeenCalled()
  })

  it('keeps a held release across a reopen, and drops it once the server restarts', async () => {
    const fake = server({
      updater: [
        {
          state: 'not-available',
          delayedUpdate: {
            version: '1.4.281',
            releasedAt: '2026-11-25T00:00:00.000Z',
            availableAt: '2026-12-02T00:00:00.000Z',
            delayDays: 7
          }
        }
      ]
    })
    stubRemoteServerApi([fake], '1.4.280')
    const store = createTestStore()
    const hostReport = () => store.getState().remoteServerUpdates.get('env-1')?.hostReport

    await store.getState().refreshRemoteServerUpdates({})
    expect(hostReport()).toEqual(held)

    // Reopening the dialog refreshes without a check.
    await store.getState().refreshRemoteServerUpdates()
    expect(hostReport()).toEqual(held)

    fake.runtimeId = 'runtime-2'
    await store.getState().refreshRemoteServerUpdates()
    expect(hostReport()).toBeNull()
  })

  it('runs one refresh at a time', async () => {
    const checks = stubRemoteServerApi(
      [server({ updater: [{ state: 'not-available' }] })],
      '1.4.280'
    )
    const store = createTestStore()

    await Promise.all([
      store.getState().refreshRemoteServerUpdates({}),
      store.getState().refreshRemoteServerUpdates({})
    ])

    expect(checks).toHaveBeenCalledTimes(1)
  })
})
