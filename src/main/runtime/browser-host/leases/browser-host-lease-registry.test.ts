import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import {
  BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY,
  type BrowserClientHostCommandEvent
} from '#shared/browser/client-hosting/browser-client-host-protocol'
import { CLIENT_HOSTED_BROWSER_PAGE_RECORD_VERSION } from '#shared/workspace-session/client-hosted-browser-page-record'
import { retireRuntimeBrowserClientPage } from '../../browser/client-pages/browser-client-page-close'
import { rehydrateClientHostedBrowserPages } from '../../browser/client-pages/client-hosted-browser-page-persistence'
import { isRecoverableByLease } from '../../browser/client-pages/runtime-browser-client-page-recovery-authority'
import {
  getRuntimeBrowserPageRegistry,
  RuntimeBrowserPageRegistry
} from '../../browser/client-pages/runtime-browser-page-registry'
import { closeClientHostedBrowserPagesForWorktree } from '../../workspaces/removal/worktree-browser-client-page-close'
import type { RuntimeKey } from '../../construction/runtime-key'
import { BrowserHostCommandLedger } from '../commands/browser-host-command-ledger'
import { BrowserHostLeaseRegistry } from './browser-host-lease-registry'
import { createBrowserHostLeases } from './create-browser-host-leases'

const FULL_CAPABILITIES = ['webview', BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY] as const

function makeRegistry(reconnectGraceMs = 15_000) {
  return new BrowserHostLeaseRegistry({
    authorityRuntimeId: 'runtime-owner',
    authorityEpoch: 'epoch-1',
    reconnectGraceMs
  })
}

function attachInput(
  overrides: Partial<Parameters<BrowserHostLeaseRegistry['attach']>[0]> & {
    pairedDeviceId: string
    connectionId: string
  }
) {
  return {
    browserHostClientId: 'desktop-profile-uuid',
    hostCapabilities: FULL_CAPABILITIES,
    pageCommandProtocolVersion: 1 as const,
    pageInventoryProtocolVersion: 1 as const,
    pageReconciliationProtocolVersion: 1 as const,
    leaseReconnectProtocolVersion: 1 as const,
    pageInventory: [],
    ...overrides
  }
}

describe('BrowserHostLeaseRegistry composite (pairedDeviceId, browserHostClientId) scoping', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('allows the same browserHostClientId on two distinct device grants without conflict and isolates their leases, pages, and tunnels', async () => {
    const registry = makeRegistry()
    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'share-a', connectionId: 'conn-a', teammate: true })
    )
    const grantB = registry.attach(
      attachInput({ pairedDeviceId: 'share-b', connectionId: 'conn-b', teammate: true })
    )

    expect(grantA.lease.browserHostClientId).toBe('desktop-profile-uuid')
    expect(grantB.lease.browserHostClientId).toBe('desktop-profile-uuid')
    expect(grantA.lease.browserHostGeneration).not.toBe(grantB.lease.browserHostGeneration)

    const deliveryA: string[] = []
    const deliveryB: string[] = []
    const settleEvent = (
      lease: typeof grantA.lease,
      event: Parameters<Parameters<BrowserHostLeaseRegistry['attachCommandDelivery']>[1]>[0]
    ) => {
      const { type: _type, command: _command, ...rest } = event
      queueMicrotask(() =>
        registry.settleClientPageCommand(
          {
            authorityEpoch: lease.authorityEpoch,
            browserHostClientId: lease.browserHostClientId,
            browserHostGeneration: lease.browserHostGeneration,
            pairedDeviceId: lease.pairedDeviceId,
            connectionId: lease.connectionId
          },
          { ...rest, result: { status: 'completed' } }
        )
      )
    }
    const detachA = registry.attachCommandDelivery(grantA.lease, (event) => {
      deliveryA.push(`${event.browserPageId}:${event.command.type}`)
      settleEvent(grantA.lease, event)
    })
    const detachB = registry.attachCommandDelivery(grantB.lease, (event) => {
      deliveryB.push(`${event.browserPageId}:${event.command.type}`)
      settleEvent(grantB.lease, event)
    })

    const pageA = await registry.createClientPage({
      browserPageId: 'page-a',
      browserHostClientId: 'desktop-profile-uuid',
      pairedDeviceId: 'share-a',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1'
    })
    const pageB = await registry.createClientPage({
      browserPageId: 'page-b',
      browserHostClientId: 'desktop-profile-uuid',
      pairedDeviceId: 'share-b',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1'
    })

    expect(pageA.browserHostGeneration).toBe(grantA.lease.browserHostGeneration)
    expect(pageB.browserHostGeneration).toBe(grantB.lease.browserHostGeneration)
    expect(deliveryA).toEqual(['page-a:createPage'])
    expect(deliveryB).toEqual(['page-b:createPage'])

    // Both leases open tunnels for the same executionHostKey without fencing each other.
    const tunnelA = registry.openTunnel({
      ...grantA.lease,
      executionHostKey: 'native:runtime-owner:1'
    })
    const tunnelB = registry.openTunnel({
      ...grantB.lease,
      executionHostKey: 'native:runtime-owner:1'
    })
    let tunnelAFenced = false
    void tunnelA.whenFenced.then(() => {
      tunnelAFenced = true
    })
    await Promise.resolve()
    expect(tunnelAFenced).toBe(false)

    // Device B cannot impersonate Device A's lease or page connection even with the same client ID.
    expect(() =>
      registry.requireLease({
        authorityEpoch: grantA.lease.authorityEpoch,
        browserHostClientId: grantA.lease.browserHostClientId,
        browserHostGeneration: grantA.lease.browserHostGeneration,
        pairedDeviceId: 'share-b'
      })
    ).toThrow('browser_host_lease_stale')
    expect(() =>
      registry.requireClientPageConnection({
        browserPageId: 'page-a',
        placement: pageA,
        pairedDeviceId: 'share-b',
        connectionId: 'conn-b'
      })
    ).toThrow('browser_host_lease_stale')

    // Releasing grant B must not fence grant A, page A, or tunnel A.
    grantB.release()
    await expect(grantB.whenFenced).resolves.toBe('released')
    await expect(tunnelB.whenFenced).resolves.toBe('lease_released')
    expect(registry.requireLease(grantA.lease)).toBe(grantA.lease)
    expect(
      registry.requireClientPage({
        authorityRuntimeId: registry.authorityRuntimeId,
        authorityEpoch: registry.authorityEpoch,
        browserPageId: 'page-a',
        browserHostClientId: pageA.browserHostClientId,
        browserHostGeneration: pageA.browserHostGeneration,
        pageHostGeneration: pageA.pageHostGeneration
      })
    ).toEqual(pageA)
    expect(tunnelAFenced).toBe(false)

    detachA()
    detachB()
    tunnelA.release()
    grantA.release()
  })

  it('prevents a second device with the same client ID from taking over retained or restored pages', () => {
    const pages = new RuntimeBrowserPageRegistry()
    const retained = pages.publishClientPage({
      browserPageId: 'page-retained',
      workspaceId: 'ws-1',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1',
      placement: {
        kind: 'client',
        browserHostClientId: 'desktop-profile-uuid',
        browserHostGeneration: 1,
        pageHostGeneration: 1
      },
      pairedDeviceId: 'device-a',
      url: 'https://example.test',
      loading: false,
      active: false
    })

    // Rehydrate a pre-change persisted row (v1, keyed by pairedDeviceId).
    const now = 1_800_000_000_000
    rehydrateClientHostedBrowserPages(pages, {
      now: () => now,
      isKnownWorktree: () => true,
      listWorkspaceSessions: () => [
        {
          activeRepoId: null,
          activeWorktreeId: null,
          activeTabId: null,
          tabsByWorktree: {},
          terminalLayoutsByTabId: {},
          clientHostedBrowserPagesByWorktree: {
            'ws-1': [
              {
                v: CLIENT_HOSTED_BROWSER_PAGE_RECORD_VERSION,
                browserPageId: 'page-restored',
                workspaceId: 'ws-1',
                browserProfileId: 'default',
                url: 'https://example.test/restored',
                title: 'Restored',
                pairedDeviceId: 'device-a',
                savedAt: now
              }
            ]
          }
        }
      ]
    })
    const restored = pages.getPage('page-restored')!

    const leaseOtherDevice = {
      authorityRuntimeId: 'runtime-owner',
      authorityEpoch: 'epoch-1',
      browserHostClientId: 'desktop-profile-uuid',
      browserHostGeneration: 2,
      pairedDeviceId: 'device-b'
    }
    const leaseSameDevice = {
      ...leaseOtherDevice,
      pairedDeviceId: 'device-a'
    }

    expect(isRecoverableByLease(retained, leaseOtherDevice)).toBe(false)
    expect(isRecoverableByLease(restored, leaseOtherDevice)).toBe(false)
    expect(isRecoverableByLease(retained, leaseSameDevice)).toBe(true)
    expect(isRecoverableByLease(restored, leaseSameDevice)).toBe(true)
  })

  it('lets a re-paired desktop attach under its new device without conflict while isolating the previous pairing’s live pages', async () => {
    const registry = makeRegistry()
    const pages = new RuntimeBrowserPageRegistry()
    const oldPairing = registry.attach(
      attachInput({ pairedDeviceId: 'pairing-old', connectionId: 'conn-old' })
    )
    const oldPage = pages.publishClientPage({
      browserPageId: 'page-from-old-pairing',
      workspaceId: 'ws-1',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1',
      placement: {
        kind: 'client',
        browserHostClientId: oldPairing.lease.browserHostClientId,
        browserHostGeneration: oldPairing.lease.browserHostGeneration,
        pageHostGeneration: 1
      },
      pairedDeviceId: 'pairing-old',
      url: 'https://example.test/old',
      loading: false,
      active: false
    })

    // Desktop re-pairs with the same profile client ID while the old pairing's lease is still live.
    const newPairing = registry.attach(
      attachInput({ pairedDeviceId: 'pairing-new', connectionId: 'conn-new' })
    )
    expect(newPairing.lease.pairedDeviceId).toBe('pairing-new')
    expect(newPairing.lease.browserHostGeneration).not.toBe(oldPairing.lease.browserHostGeneration)

    // The new pairing cannot take over live (retained) pages from the old pairing; they stay closeable.
    expect(isRecoverableByLease(oldPage, newPairing.lease)).toBe(false)

    oldPairing.release()
    await expect(oldPairing.whenFenced).resolves.toBe('released')
    expect(registry.requireLease(newPairing.lease)).toBe(newPairing.lease)

    newPairing.release()
  })
})

describe('closing a page that is still being restored', () => {
  const setup = async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: RuntimeKey is an opaque phantom-branded WeakMap key.
    const key = {} as RuntimeKey
    const pages = getRuntimeBrowserPageRegistry(key)
    const leases = createBrowserHostLeases(
      { key, runtimeId: '00000000-0000-4000-8000-000000000001' },
      () => {}
    )
    const issue = BrowserHostCommandLedger.prototype.issue
    let issues = 0
    // An unfixed loop never yields, so vitest's timer cannot stop it; closing the ledger does.
    const spy = vi.spyOn(BrowserHostCommandLedger.prototype, 'issue').mockImplementation(function (
      this: BrowserHostCommandLedger,
      ...args
    ) {
      issues += 1
      if (issues > 50) {
        this.close()
      }
      return issue.apply(this, args)
    })
    const page = {
      browserPageId: 'page-a',
      workspaceId: 'ws-1',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1'
    }
    let connections = 0
    const connect = (pageInventory: Parameters<typeof leases.attach>[0]['pageInventory'] = []) => {
      connections += 1
      const handle = leases.attach({
        browserHostClientId: 'desktop-a',
        connectionId: `conn-${connections}`,
        pairedDeviceId: 'device-a',
        hostCapabilities: [
          'webview',
          BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY,
          BROWSER_CLIENT_PAGE_INITIALIZATION_CAPABILITY
        ],
        pageCommandProtocolVersion: 1,
        pageInventoryProtocolVersion: 1,
        pageReconciliationProtocolVersion: 1,
        leaseReconnectProtocolVersion: 1,
        pageInventory
      })
      const { lease } = handle
      const closes: string[] = []
      const answer = (event: BrowserClientHostCommandEvent) => {
        const { type: _type, command, ...rest } = event
        if (command.type === 'closePage') {
          closes.push(event.browserPageId)
        }
        // A real answer crosses the network, so it needs the event loop to turn.
        setImmediate(() =>
          leases.settleClientPageCommand(lease, {
            ...rest,
            result: {
              status: 'completed',
              ...(command.type === 'navigate' ? { value: command.url } : {})
            }
          })
        )
      }
      const detach = leases.attachCommandDelivery(lease, answer)
      leases.sealClientPageInitializations(lease, false)
      const drop = () => {
        detach()
        handle.disconnect()
      }
      return { lease, closes, drop, release: handle.release }
    }
    const open = (browserPageId: string) =>
      leases.createClientPage({
        ...page,
        browserPageId,
        browserHostClientId: 'desktop-a',
        pairedDeviceId: 'device-a'
      })
    const host = connect()
    const placement = await open('page-a')
    const published = pages.publishClientPage({
      ...page,
      placement,
      pairedDeviceId: 'device-a',
      url: 'https://example.test/',
      loading: false,
      active: true
    })
    const { kind: _kind, ...placed } = placement
    const inventory = {
      ...page,
      ...placed,
      authorityRuntimeId: leases.authorityRuntimeId,
      authorityEpoch: leases.authorityEpoch,
      state: 'outcomeUnknown' as const
    }
    const restore = () =>
      leases.admitClientPageInitialization(host.lease, {
        ...page,
        expected: placement,
        previous: inventory,
        url: 'https://example.test/',
        isCurrent: () => true,
        resolveExecutionHostKey: () => new Promise(() => {}),
        publish: () => {}
      })
    expect(restore()).toBe('queued')
    await new Promise((resolve) => setImmediate(resolve))
    issues = 0
    return {
      key,
      pages,
      leases,
      host,
      published,
      inventory,
      connect,
      open,
      issued: () => issues,
      done: () => spy.mockRestore()
    }
  }
  const turn = async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
  }

  it('does not retry the close until the computer returns, then closes the page', async () => {
    const t = await setup()
    try {
      t.host.drop()
      await turn()
      const before = t.issued()
      await retireRuntimeBrowserClientPage(
        {
          getRuntimeBrowserPageRegistry: () => t.pages,
          getBrowserHostLeaseRegistry: () => t.leases,
          retireRuntimeOwnedBrowserSessionTab: () => true,
          notifyBrowserPageList: () => {},
          resolveBrowserWorkspace: async (selector) => ({ id: selector })
        },
        t.published
      )
      await turn()
      expect(t.issued() - before).toBe(1)
      const back = t.connect([t.inventory])
      await vi.waitFor(() => {
        expect(back.closes).toEqual(['page-a'])
        expect(t.leases.getPlacement('page-a')).toBeUndefined()
      })
      await expect(t.open('page-a')).resolves.toMatchObject({ kind: 'client' })
      back.release()
    } finally {
      t.done()
    }
  })

  it('sends one close when its workspace is removed, and new pages still open', async () => {
    const t = await setup()
    try {
      closeClientHostedBrowserPagesForWorktree(
        t.key,
        { hostLeases: t.leases, retireRuntimeOwnedBrowserSessionTab: () => true },
        'ws-1'
      )
      await turn()
      expect(t.issued()).toBe(1)
      await vi.waitFor(() => {
        expect(t.host.closes).toEqual(['page-a'])
      })
      await expect(t.open('page-b')).resolves.toMatchObject({ kind: 'client' })
      t.host.release()
    } finally {
      t.done()
    }
  })
})
