import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '../../../../shared/browser/client-hosting/browser-client-automation-protocol'
import { CLIENT_HOSTED_BROWSER_PAGE_RECORD_VERSION } from '../../../../shared/workspace-session/client-hosted-browser-page-record'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import { withRefreshedClientHost } from '../../../../shared/workspace-layout/commands/workspace-layout-browser-client-host'
import { rehydrateClientHostedBrowserPages } from '../../browser/client-pages/client-hosted-browser-page-persistence'
import { isRecoverableByLease } from '../../browser/client-pages/runtime-browser-client-page-recovery-authority'
import { RuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { BrowserHostLeaseRegistry } from './browser-host-lease-registry'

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

  it('preserves reconnect within grace while a sibling grant uses the same client ID', async () => {
    vi.useFakeTimers()
    const registry = makeRegistry(5_000)
    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a1', teammate: true })
    )
    const grantB = registry.attach(
      attachInput({ pairedDeviceId: 'device-b', connectionId: 'conn-b1', teammate: true })
    )

    grantA.disconnect()
    expect(() => registry.requireLease(grantA.lease)).toThrow('browser_host_lease_reconnecting')
    expect(registry.requireLease(grantB.lease)).toBe(grantB.lease)

    vi.advanceTimersByTime(2_000)
    const reconnectedA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a2', teammate: true })
    )
    expect(reconnectedA.lease.browserHostGeneration).toBe(grantA.lease.browserHostGeneration)
    expect(reconnectedA.lease.connectionId).toBe('conn-a2')
    expect(registry.requireLease(reconnectedA.lease)).toBe(reconnectedA.lease)

    // Grace timer was cleared on reconnect and does not fence grantA or grantB.
    vi.advanceTimersByTime(10_000)
    expect(registry.requireLease(reconnectedA.lease)).toBe(reconnectedA.lease)
    expect(registry.requireLease(grantB.lease)).toBe(grantB.lease)

    reconnectedA.release()
    grantB.release()
  })

  it('supports re-pair hand-over and pre-change saved tab records without pairedDeviceId', async () => {
    const registry = makeRegistry()
    const oldPairing = registry.attach(
      attachInput({ pairedDeviceId: 'pairing-old', connectionId: 'conn-old' })
    )
    // Desktop re-pairs before the old pairing's lease finishes fencing.
    const newPairing = registry.attach(
      attachInput({ pairedDeviceId: 'pairing-new', connectionId: 'conn-new' })
    )
    expect(newPairing.lease.pairedDeviceId).toBe('pairing-new')
    expect(newPairing.lease.browserHostGeneration).not.toBe(oldPairing.lease.browserHostGeneration)

    oldPairing.release()
    await expect(oldPairing.whenFenced).resolves.toBe('released')
    expect(registry.requireLease(newPairing.lease)).toBe(newPairing.lease)

    // Old saved browser tab record from before pairedDeviceId was persisted still refreshes on re-pair.
    const model: WorkspaceLayoutModel = {
      hostId: 'local',
      records: {},
      legacy: { terminalRowOwners: {} },
      workspaces: {
        'ws-1': {
          worktreeId: 'ws-1',
          tabs: [],
          groups: [],
          browserTabs: [
            {
              id: 'tab-legacy',
              pageIds: ['page-legacy'],
              createdAt: 100,
              clientHost: {
                browserHostClientId: 'desktop-profile-uuid',
                desktopOnly: true,
                savedAt: 100
              }
            }
          ]
        }
      }
    }
    const refreshed = withRefreshedClientHost(
      { ok: true, model, result: {}, effects: { stopPtyIds: [], startPaneKeys: [] } },
      'ws-1',
      'tab-legacy',
      {
        browserHostClientId: 'desktop-profile-uuid',
        pairedDeviceId: 'pairing-new',
        desktopOnly: true,
        savedAt: 200
      }
    )
    expect(refreshed.ok).toBe(true)
    if (refreshed.ok) {
      expect(refreshed.model.workspaces['ws-1']?.browserTabs?.[0]?.clientHost).toEqual({
        browserHostClientId: 'desktop-profile-uuid',
        pairedDeviceId: 'pairing-new',
        desktopOnly: true,
        savedAt: 200
      })
    }

    newPairing.release()
  })

  it('enforces per-connection and per-device capacity limits independently per device grant', () => {
    const registry = makeRegistry()
    const first = registry.attach(
      attachInput({
        browserHostClientId: 'client-1',
        pairedDeviceId: 'device-a',
        connectionId: 'conn-shared'
      })
    )
    expect(() =>
      registry.attach(
        attachInput({
          browserHostClientId: 'client-2',
          pairedDeviceId: 'device-a',
          connectionId: 'conn-shared'
        })
      )
    ).toThrow('browser_host_connection_capacity')

    const second = registry.attach(
      attachInput({
        browserHostClientId: 'client-2',
        pairedDeviceId: 'device-a',
        connectionId: 'conn-2'
      })
    )
    const third = registry.attach(
      attachInput({
        browserHostClientId: 'client-3',
        pairedDeviceId: 'device-a',
        connectionId: 'conn-3'
      })
    )
    const fourth = registry.attach(
      attachInput({
        browserHostClientId: 'client-4',
        pairedDeviceId: 'device-a',
        connectionId: 'conn-4'
      })
    )
    expect(() =>
      registry.attach(
        attachInput({
          browserHostClientId: 'client-5',
          pairedDeviceId: 'device-a',
          connectionId: 'conn-5'
        })
      )
    ).toThrow('browser_host_device_capacity')

    // A second grant with the same client ID has its own per-device allowance.
    const otherGrant = registry.attach(
      attachInput({
        browserHostClientId: 'client-1',
        pairedDeviceId: 'device-b',
        connectionId: 'conn-b1'
      })
    )
    expect(otherGrant.lease.pairedDeviceId).toBe('device-b')

    first.release()
    second.release()
    third.release()
    fourth.release()
    otherGrant.release()
  })
})
