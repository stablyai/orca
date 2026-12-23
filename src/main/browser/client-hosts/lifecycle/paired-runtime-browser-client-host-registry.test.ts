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
  it('retires only the captured authority, including when a replacement reuses its composition', async () => {
    const closed: string[] = []
    const routes: string[] = []
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input) => {
        let runtime = input.authorityRuntimeId
        return {
          start: async () => authority,
          replaceAuthority: async (next) => {
            runtime = next.authorityRuntimeId
            return authority
          },
          retirePage: async () => true,
          hostsPage: () => true,
          isIdle: () => false,
          close: async () => {
            closed.push(runtime)
            return true
          },
          whenClosed: async () => undefined
        }
      }
    })
    const start = (authorityRuntimeId: string) =>
      registry.start({ environmentId: 'environment-a', pairingRevision: 1, authorityRuntimeId })
    const capture = (runtime: string) =>
      registry.captureRetirement(
        'environment-a',
        () => () => routes.push(runtime),
        new Error('Managed update')
      )
    const started = start('runtime-a')
    const retireOriginal = capture('runtime-a')
    expect(retireOriginal).toBeDefined()
    await started
    await start('runtime-b')
    await retireOriginal?.()
    expect(closed).toEqual([])
    expect(routes).toEqual([])

    const retireReplacement = capture('runtime-b')
    expect(retireReplacement).toBeDefined()
    await retireReplacement?.()
    expect(closed).toEqual(['runtime-b'])
    expect(routes).toEqual(['runtime-b'])
    await registry.close()
  })

  it('accepts a new host once a failed authority replacement finishes failing its cleanup', async () => {
    let failCleanup = (_error: Error): void => {}
    const cleanup = new Promise<void>((_resolve, reject) => {
      failCleanup = reject
    })
    const started: string[] = []
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: (input) => {
        started.push(input.authorityRuntimeId)
        const first = started.length === 1
        return {
          start: async () => authority,
          replaceAuthority: async () => {
            throw new Error('replacement attach failed')
          },
          retirePage: async () => true,
          hostsPage: () => false,
          isIdle: () => false,
          close: async () => !first,
          whenClosed: () => (first ? cleanup : Promise.resolve())
        }
      }
    })
    const start = (authorityRuntimeId: string) =>
      registry.start({ environmentId: 'environment-a', pairingRevision: 1, authorityRuntimeId })

    await start('runtime-a')
    await expect(start('runtime-b')).rejects.toThrow('replacement attach failed')
    await expect(start('runtime-b')).rejects.toThrow(
      'paired_runtime_browser_client_host_cleanup_pending'
    )

    failCleanup(new Error('browser_client_page_renderer_request_timeout'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(start('runtime-b')).resolves.toEqual(authority)
    expect(started).toEqual(['runtime-a', 'runtime-b'])
  })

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

    it('releases a lease that hosts no pages so the host can idle-stop, and reopens on demand', async () => {
      const { hosts, start } = createRegistry()
      await start()

      await vi.advanceTimersByTimeAsync(IDLE_MS)
      expect(hosts[0].closed).toBe(true)

      await start()
      expect(hosts).toHaveLength(2)
      expect(hosts[1].closed).toBe(false)
    })

    it('keeps the lease while it hosts a page, then releases it a full period after the page goes', async () => {
      const { hosts, start } = createRegistry()
      await start()
      hosts[0].idle = false
      await vi.advanceTimersByTimeAsync(10 * IDLE_MS)
      expect(hosts[0].closed).toBe(false)

      hosts[0].idle = true
      hosts[0].settle()
      await vi.advanceTimersByTimeAsync(IDLE_MS - 1)
      expect(hosts[0].closed).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      expect(hosts[0].closed).toBe(true)
    })

    it('restarts the idle clock on every start, so a caller about to place a page keeps the lease', async () => {
      const { hosts, start } = createRegistry()
      await start()
      await vi.advanceTimersByTimeAsync(IDLE_MS - 1)

      await start()
      await vi.advanceTimersByTimeAsync(IDLE_MS - 1)
      expect(hosts[0].closed).toBe(false)
      expect(hosts).toHaveLength(1)
    })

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

    it('stops every idle clock once the registry closes', async () => {
      const { registry, start } = createRegistry()
      await start()
      await registry.close()
      expect(vi.getTimerCount()).toBe(0)
    })
  })
})
