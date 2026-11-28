import { describe, expect, it } from 'vitest'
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

  it('retires only the lease it captured, never a same-id lease started after it', async () => {
    const closed: number[] = []
    let created = 0
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      createComposition: () => {
        const lease = ++created
        return {
          start: async () => authority,
          replaceAuthority: async () => authority,
          retirePage: async () => true,
          hostsPage: () => false,
          close: async () => {
            closed.push(lease)
            return true
          },
          whenClosed: () => Promise.resolve()
        }
      }
    })
    const start = (pairingRevision: number) =>
      registry.start({ environmentId: 'environment-a', pairingRevision, authorityRuntimeId: 'r' })
    await start(1)
    const captured = registry.leases().get('environment-a')!

    // Removed and saved again under the same id before the queued retirement runs.
    await registry.closeEnvironment('environment-a')
    await start(2)
    const retired = await registry.retireEnvironment(
      'environment-a',
      new Error('removed'),
      captured
    )

    expect(retired).toBe(false)
    expect(closed).toEqual([1])
    expect(registry.environmentIds()).toEqual(['environment-a'])
  })

  it('announces a lease when it starts, still in flight, and not for a start that reuses it', async () => {
    const onCreated: string[] = []
    let attach = (): void => {}
    const attached = new Promise<void>((resolve) => (attach = resolve))
    const registry = new PairedRuntimeBrowserClientHostRegistry({
      onCreated: (environmentId) => onCreated.push(environmentId),
      createComposition: () => ({
        start: async () => {
          await attached
          return authority
        },
        replaceAuthority: async () => authority,
        retirePage: async () => true,
        hostsPage: () => false,
        close: async () => true,
        whenClosed: () => Promise.resolve()
      })
    })
    const input = { environmentId: 'environment-a', pairingRevision: 1, authorityRuntimeId: 'r' }

    const first = registry.start(input)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onCreated).toEqual(['environment-a'])
    attach()
    await first
    await registry.start(input)

    expect(onCreated).toEqual(['environment-a'])
  })
})
