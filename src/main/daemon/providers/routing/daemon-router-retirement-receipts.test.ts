import '../../pty-subprocess/testing/mock-descendant-sweep'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { rename } from 'node:fs/promises'
import type { ShutdownIfIdleResult } from '../../protocol/daemon-rpc-contract'
import {
  disconnectDaemon,
  replaceDaemonProvider,
  requestIdleDaemonRetirement
} from '../lifecycle/daemon-provider-state'
import { createRelayCensusDaemon } from '../../../orcad/daemon/orcad-relay-census.test-fixture'

const cleanups: (() => Promise<void>)[] = []
async function daemon(...options: Parameters<typeof createRelayCensusDaemon>) {
  const fixture = await createRelayCensusDaemon(...options)
  cleanups.unshift(fixture.remove)
  return {
    dir: fixture.dir,
    start: async () => {
      const running = await fixture.start()
      cleanups.unshift(running.stop)
      return running
    }
  }
}

afterEach(async () => {
  const teardown = [() => vi.restoreAllMocks(), disconnectDaemon, ...cleanups.splice(0)]
  const failures: unknown[] = []
  for (const cleanup of teardown) {
    try {
      await cleanup()
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Daemon retirement receipt teardown failed')
  }
})

describe.skipIf(process.platform === 'win32')('daemon retirement receipts and relay counts', () => {
  it('keeps existing no-argument retirement working and rejects relays admitted before shutdownIfIdle', async () => {
    const idleDaemon = await (await daemon()).start()
    replaceDaemonProvider(idleDaemon.adapter)
    await expect(requestIdleDaemonRetirement()).resolves.toEqual({ state: 'retiring' })
    expect(idleDaemon.adapter.hasRetiredForIdle()).toBe(true)

    const busyDaemon = await (await daemon()).start()
    replaceDaemonProvider(busyDaemon.adapter)
    const realRequest = busyDaemon.client.request.bind(busyDaemon.client)
    let admitted: string | undefined
    vi.spyOn(busyDaemon.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type === 'shutdownIfIdle') {
          admitted = (await busyDaemon.spawn('admitted-after-census')).relayId
        }
        return realRequest(type, payload, timeout, signal)
      }
    )
    await expect(requestIdleDaemonRetirement()).resolves.toMatchObject({
      state: 'busy',
      liveSessions: 1
    })
    expect(admitted).toBeDefined()
    await expect(busyDaemon.client.request('relayList', {})).resolves.toMatchObject({
      relays: [{ relayId: admitted, exit: null }]
    })
  })

  it('keeps an accepted retirement receipt tied to the start that retired', async () => {
    const fixture = await daemon()
    const original = await fixture.start()
    replaceDaemonProvider(original.adapter)
    const realRequest = original.client.request.bind(original.client)
    let originalRetirement: ShutdownIfIdleResult | undefined
    let replacement: Awaited<ReturnType<typeof fixture.start>> | undefined
    vi.spyOn(original.client, 'request').mockImplementation(
      async (type, payload, timeout, signal) => {
        if (type !== 'shutdownIfIdle' || originalRetirement) {
          return realRequest(type, payload, timeout, signal)
        }
        const result = await realRequest<ShutdownIfIdleResult>(type, payload, timeout, signal)
        originalRetirement = result
        if (result.retiring) {
          await rename(original.client.socketPath, `${original.client.socketPath}.old`)
          original.client.disconnect()
          replacement = await fixture.start()
          await original.adapter.establishLifecycleLease()
        }
        return result
      }
    )
    await expect(requestIdleDaemonRetirement()).resolves.toEqual({ state: 'unverifiable' })
    expect(originalRetirement).toMatchObject({ retiring: true })
    expect(replacement).toBeDefined()
    expect(original.client.getDaemonIdentity()?.launchNonce).toBe(replacement?.launchNonce)
    expect(original.adapter.hasRetiredForIdle()).toBe(false)
    await expect(requestIdleDaemonRetirement()).resolves.toEqual({ state: 'unverifiable' })
    await expect(replacement?.spawn('replacement-still-accepting')).resolves.toHaveProperty(
      'relayId'
    )
  })
})
