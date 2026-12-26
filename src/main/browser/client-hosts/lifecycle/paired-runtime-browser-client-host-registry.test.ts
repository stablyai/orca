import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import { PairedRuntimeBrowserClientHostRegistry } from './paired-runtime-browser-client-host-registry'

const authority: BrowserClientHostLeaseAuthority = {
  authorityRuntimeId: 'runtime-b',
  authorityEpoch: 'epoch-b',
  browserHostClientId: 'client-a',
  browserHostGeneration: 1,
  pageCommandProtocolVersion: 1
}

describe('PairedRuntimeBrowserClientHostRegistry', () => {
  describe('idle lease release', () => {
    const IDLE_MS = 120_000

    afterEach(() => {
      vi.useRealTimers()
    })

    function createRegistry() {
      vi.useFakeTimers()
      const hosts: { idle: boolean; closed: boolean; settle(): void }[] = []
      let retireGate: Promise<void> = Promise.resolve()
      const registry = new PairedRuntimeBrowserClientHostRegistry({
        idleReleaseMs: IDLE_MS,
        createComposition: (_input, { onActivitySettled }) => {
          const host = { idle: true, closed: false, settle: onActivitySettled }
          hosts.push(host)
          return {
            start: async () => authority,
            replaceAuthority: async () => authority,
            retirePage: async () => {
              await retireGate
              return true
            },
            hostsPage: () => false,
            isIdle: () => !host.closed && host.idle,
            close: async () => {
              host.closed = true
              return true
            },
            whenClosed: async () => undefined
          }
        }
      })
      const start = () =>
        registry.start({
          environmentId: 'environment-a',
          pairingRevision: 1,
          authorityRuntimeId: 'runtime-a'
        })
      return {
        registry,
        hosts,
        start,
        blockQueue: () => {
          let release = (): void => {}
          retireGate = new Promise((resolve) => {
            release = resolve
          })
          void registry.retirePage('environment-a', 'page-a', 1)
          return release
        }
      }
    }

    it('keeps the lease when a page arrives after its release was queued', async () => {
      const { hosts, start, blockQueue } = createRegistry()
      await start()
      const unblock = blockQueue()
      // The clock runs out while the environment's queue is still busy.
      await vi.advanceTimersByTimeAsync(IDLE_MS)
      expect(hosts[0].closed).toBe(false)

      hosts[0].idle = false
      unblock()
      await vi.advanceTimersByTimeAsync(0)
      expect(hosts[0].closed).toBe(false)
    })

    it('keeps the lease when a start queued ahead of the release restarts the clock', async () => {
      const { hosts, start, blockQueue } = createRegistry()
      await start()
      const unblock = blockQueue()
      const restarted = start()
      await vi.advanceTimersByTimeAsync(IDLE_MS)

      unblock()
      await restarted
      await vi.advanceTimersByTimeAsync(0)
      expect(hosts[0].closed).toBe(false)
      expect(hosts).toHaveLength(1)
    })
  })
})
