import { afterEach, describe, expect, it, vi } from 'vitest'
import { BROWSER_CLIENT_AUTOMATION_HOST_CAPABILITY } from '#shared/browser/client-hosting/browser-client-automation-protocol'
import type { BrowserClientHostCommandEvent } from '#shared/browser/client-hosting/browser-client-host-protocol'
import { BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY } from '#shared/browser/client-hosting/browser-client-profile-switch-protocol'
import { CLIENT_HOSTED_BROWSER_PAGE_RECORD_VERSION } from '#shared/workspace-session/client-hosted-browser-page-record'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { retireRuntimeBrowserClientPage } from '../../browser/client-pages/browser-client-page-close'
import {
  persistClientHostedBrowserPages,
  rehydrateClientHostedBrowserPages
} from '../../browser/client-pages/client-hosted-browser-page-persistence'
import { isRecoverableByLease } from '../../browser/client-pages/runtime-browser-client-page-recovery-authority'
import {
  getRuntimeBrowserPageRegistry,
  RuntimeBrowserPageRegistry
} from '../../browser/client-pages/runtime-browser-page-registry'
import type { RuntimeKey } from '../../construction/runtime-key'
import { BrowserRowRetirement } from '../../session-tabs/layout/browser-row-retirement'
import { closeClientHostedBrowserPagesForWorktree } from '../../workspaces/removal/worktree-browser-client-page-close'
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

describe('BrowserHostLeaseRegistry detached close during reconnect grace', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function createCloseHarness(
    registry: BrowserHostLeaseRegistry,
    pages: RuntimeBrowserPageRegistry
  ) {
    let session: WorkspaceSessionState = {
      activeRepoId: null,
      activeWorktreeId: 'ws-1',
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {}
    }
    const persistenceHost = {
      getWorkspaceSession: () => session,
      setWorkspaceSession: (_worktreeId: string, next: WorkspaceSessionState) => {
        session = next
      }
    }
    const syncSaved = (worktreeId: string) => {
      persistClientHostedBrowserPages(persistenceHost, pages.everyPage(worktreeId), worktreeId)
    }
    const retirement = new BrowserRowRetirement({
      closeSaved: () => false,
      republishClientRows: syncSaved,
      getRows: () => undefined,
      publish: () => {}
    })
    const host = {
      getRuntimeBrowserPageRegistry: () => pages,
      getBrowserHostLeaseRegistry: () => registry,
      retireRuntimeOwnedBrowserSessionTab: (worktreeId: string, browserPageId: string) =>
        retirement.retire(worktreeId, browserPageId),
      notifyHeadlessBrowserSessionTabsChanged: () => {},
      notifyBrowserPageList: (page: { workspaceId: string }) => syncSaved(page.workspaceId),
      resolveBrowserWorkspace: async () => ({ id: 'ws-1', path: '/ws-1' }),
      readBrowserTabBar: () => undefined
    }
    return {
      host,
      syncSaved,
      getSession: () => session
    }
  }

  function settleCommand(
    registry: BrowserHostLeaseRegistry,
    lease: ReturnType<BrowserHostLeaseRegistry['attach']>['lease'],
    event: BrowserClientHostCommandEvent,
    result: { status: 'completed' } | { status: 'failed'; errorCode: string } = {
      status: 'completed'
    }
  ) {
    const { type: _type, command: _command, ...rest } = event
    registry.settleClientPageCommand(
      {
        authorityEpoch: lease.authorityEpoch,
        browserHostClientId: lease.browserHostClientId,
        browserHostGeneration: lease.browserHostGeneration,
        pairedDeviceId: lease.pairedDeviceId,
        connectionId: lease.connectionId
      },
      { ...rest, result }
    )
  }

  async function createPublishedPage(
    registry: BrowserHostLeaseRegistry,
    pages: RuntimeBrowserPageRegistry,
    lease: ReturnType<BrowserHostLeaseRegistry['attach']>['lease'],
    browserPageId: string,
    syncSaved: (worktreeId: string) => void
  ) {
    const placement = await registry.createClientPage({
      browserPageId,
      browserHostClientId: lease.browserHostClientId,
      pairedDeviceId: lease.pairedDeviceId,
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1',
      workspaceId: 'ws-1'
    })
    const page = pages.publishClientPage({
      browserPageId,
      workspaceId: 'ws-1',
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1',
      placement,
      pairedDeviceId: lease.pairedDeviceId,
      url: `https://example.test/${browserPageId}`,
      loading: false,
      active: true
    })
    syncSaved('ws-1')
    return page
  }

  it('closes during reconnect grace, removes the saved row across rehydrate, and leaves a second device untouched', async () => {
    vi.useFakeTimers()
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, syncSaved, getSession } = createCloseHarness(registry, pages)

    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a' })
    )
    const grantB = registry.attach(
      attachInput({ pairedDeviceId: 'device-b', connectionId: 'conn-b' })
    )
    const deliveredA: BrowserClientHostCommandEvent[] = []
    const deliveredB: BrowserClientHostCommandEvent[] = []
    const detachA = registry.attachCommandDelivery(grantA.lease, (event) => {
      deliveredA.push(event)
      queueMicrotask(() => settleCommand(registry, grantA.lease, event))
    })
    const detachB = registry.attachCommandDelivery(grantB.lease, (event) => {
      deliveredB.push(event)
      queueMicrotask(() => settleCommand(registry, grantB.lease, event))
    })

    const pageA = await createPublishedPage(registry, pages, grantA.lease, 'page-a', syncSaved)
    const pageB = await createPublishedPage(registry, pages, grantB.lease, 'page-b', syncSaved)
    expect(
      getSession().clientHostedBrowserPagesByWorktree?.['ws-1']?.map((r) => r.browserPageId)
    ).toEqual(['page-a', 'page-b'])

    // Device A drops into reconnect grace; no replacement attach occurs.
    detachA()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(
      getSession().clientHostedBrowserPagesByWorktree?.['ws-1']?.map((r) => r.browserPageId)
    ).toEqual(['page-b'])

    // Rehydrating into a fresh registry does not bring the closed row back.
    const rehydrated = new RuntimeBrowserPageRegistry()
    rehydrateClientHostedBrowserPages(rehydrated, {
      isKnownWorktree: () => true,
      listWorkspaceSessions: () => [getSession()]
    })
    expect(rehydrated.getPage('page-a')).toBeUndefined()
    expect(rehydrated.getPage('page-b')).toBeDefined()

    // Device B received nothing for page-a and its own page stays usable.
    expect(deliveredB.map((e) => `${e.browserPageId}:${e.command.type}`)).toEqual([
      'page-b:createPage'
    ])
    const navB = registry.issueClientPageCommand(
      {
        authorityRuntimeId: registry.authorityRuntimeId,
        authorityEpoch: registry.authorityEpoch,
        browserPageId: 'page-b',
        browserHostClientId: pageB.placement.browserHostClientId,
        browserHostGeneration: pageB.placement.browserHostGeneration,
        pageHostGeneration: pageB.placement.pageHostGeneration
      },
      { type: 'navigate', url: 'https://example.test/still-live' }
    )
    await expect(navB.result).resolves.toEqual({ status: 'completed' })

    // Grace expiry fences grant A cleanly without leaking placement/grant or restoring page-a.
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(grantA.whenFenced).resolves.toBe('released')
    expect(registry.getPlacement('page-a')).toBeUndefined()
    expect(registry.getClientPageExecutionHostKey('page-a')).toBeUndefined()
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(registry.requireLease(grantB.lease)).toBe(grantB.lease)

    detachB()
    grantB.release()
  })

  it('replays the queued close exactly once when the same device returns with its page alive and cleans up placement and grant', async () => {
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, syncSaved } = createCloseHarness(registry, pages)

    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a-1' })
    )
    const detachA1 = registry.attachCommandDelivery(grantA.lease, (event) => {
      queueMicrotask(() => settleCommand(registry, grantA.lease, event))
    })
    const pageA = await createPublishedPage(registry, pages, grantA.lease, 'page-a', syncSaved)

    detachA1()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(registry.getPlacement('page-a')).toEqual(pageA.placement)

    const restored = registry.attach(
      attachInput({
        pairedDeviceId: 'device-a',
        connectionId: 'conn-a-2',
        pageInventory: [
          {
            authorityRuntimeId: registry.authorityRuntimeId,
            authorityEpoch: registry.authorityEpoch,
            browserHostClientId: grantA.lease.browserHostClientId,
            browserHostGeneration: grantA.lease.browserHostGeneration,
            pageHostGeneration: pageA.placement.pageHostGeneration,
            browserPageId: 'page-a',
            browserProfileId: 'default',
            executionHostKey: 'native:runtime-owner:1',
            workspaceId: 'ws-1',
            state: 'active',
            currentUrl: 'https://example.test/page-a'
          }
        ]
      })
    )
    expect(restored.lease.browserHostGeneration).toBe(grantA.lease.browserHostGeneration)

    const replayed: BrowserClientHostCommandEvent[] = []
    const detachA2 = registry.attachCommandDelivery(restored.lease, (event) => {
      replayed.push(event)
      queueMicrotask(() => settleCommand(registry, restored.lease, event))
    })
    expect(replayed).toHaveLength(1)
    expect(replayed[0]).toMatchObject({
      browserPageId: 'page-a',
      commandSequence: 2,
      command: { type: 'closePage' }
    })

    // Flush microtasks for command settlement and background placement/grant retirement.
    await Promise.resolve()
    await Promise.resolve()
    expect(registry.getPlacement('page-a')).toBeUndefined()
    expect(registry.getClientPageExecutionHostKey('page-a')).toBeUndefined()

    detachA2()
    restored.release()
  })

  it('retires a queued detached close before replay when the same device returns with an empty inventory so its lease survives', async () => {
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, syncSaved } = createCloseHarness(registry, pages)

    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a-1' })
    )
    const detachA1 = registry.attachCommandDelivery(grantA.lease, (event) => {
      queueMicrotask(() => settleCommand(registry, grantA.lease, event))
    })
    const pageA = await createPublishedPage(registry, pages, grantA.lease, 'page-a', syncSaved)

    detachA1()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })

    // Fresh desktop reconnects inside grace with an empty inventory.
    const restored = registry.attach(
      attachInput({
        pairedDeviceId: 'device-a',
        connectionId: 'conn-a-fresh',
        pageInventory: []
      })
    )
    expect(restored.lease.browserHostGeneration).toBe(grantA.lease.browserHostGeneration)
    expect(registry.getPlacement('page-a')).toBeUndefined()
    expect(registry.getClientPageExecutionHostKey('page-a')).toBeUndefined()

    const replayed: BrowserClientHostCommandEvent[] = []
    const detachA2 = registry.attachCommandDelivery(restored.lease, (event) => {
      replayed.push(event)
      queueMicrotask(() => settleCommand(registry, restored.lease, event))
    })
    expect(replayed).toEqual([])

    // Lease remains active and can host new pages without hitting sequence_gap.
    const nextPlacement = await registry.createClientPage({
      browserPageId: 'page-new',
      browserHostClientId: restored.lease.browserHostClientId,
      pairedDeviceId: restored.lease.pairedDeviceId,
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1',
      workspaceId: 'ws-1'
    })
    expect(nextPlacement.browserHostGeneration).toBe(restored.lease.browserHostGeneration)

    detachA2()
    restored.release()
  })

  it('propagates a live page refusal and accepts a retry during reconnect when a close was already issued', async () => {
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, syncSaved, getSession } = createCloseHarness(registry, pages)

    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a-1' })
    )
    let closeMode: 'refuse' | 'hold' = 'refuse'
    const delivered: BrowserClientHostCommandEvent[] = []
    const detachA1 = registry.attachCommandDelivery(grantA.lease, (event) => {
      delivered.push(event)
      if (event.command.type === 'closePage') {
        if (closeMode === 'refuse') {
          queueMicrotask(() =>
            settleCommand(registry, grantA.lease, event, {
              status: 'failed',
              errorCode: 'browser_close_refused'
            })
          )
        }
        return
      }
      queueMicrotask(() => settleCommand(registry, grantA.lease, event))
    })
    const pageA = await createPublishedPage(registry, pages, grantA.lease, 'page-a', syncSaved)

    // Live refusal reaches the user and leaves the page and saved row intact.
    await expect(retireRuntimeBrowserClientPage(host, pageA)).rejects.toThrow(
      'browser_close_refused'
    )
    expect(pages.getPage('page-a')).toBeDefined()
    expect(registry.getPlacement('page-a')).toEqual(pageA.placement)
    expect(
      getSession().clientHostedBrowserPagesByWorktree?.['ws-1']?.map((r) => r.browserPageId)
    ).toEqual(['page-a'])

    // A close sent right before disconnect is already issued; a retry while reconnecting accepts it without issuing a second close.
    closeMode = 'hold'
    const inFlightClose = retireRuntimeBrowserClientPage(host, pageA)
    await Promise.resolve()
    const closeCountBeforeDrop = delivered.filter((e) => e.command.type === 'closePage').length

    detachA1()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(getSession().clientHostedBrowserPagesByWorktree?.['ws-1']).toBeUndefined()

    // Returning with page alive replays only the original in-flight close (never a second one).
    const restored = registry.attach(
      attachInput({
        pairedDeviceId: 'device-a',
        connectionId: 'conn-a-2',
        pageInventory: [
          {
            authorityRuntimeId: registry.authorityRuntimeId,
            authorityEpoch: registry.authorityEpoch,
            browserHostClientId: grantA.lease.browserHostClientId,
            browserHostGeneration: grantA.lease.browserHostGeneration,
            pageHostGeneration: pageA.placement.pageHostGeneration,
            browserPageId: 'page-a',
            browserProfileId: 'default',
            executionHostKey: 'native:runtime-owner:1',
            workspaceId: 'ws-1',
            state: 'active',
            currentUrl: 'https://example.test/page-a'
          }
        ]
      })
    )
    const replayed: BrowserClientHostCommandEvent[] = []
    const detachA2 = registry.attachCommandDelivery(restored.lease, (event) => {
      replayed.push(event)
      queueMicrotask(() => settleCommand(registry, restored.lease, event))
    })
    expect(replayed).toHaveLength(1)
    expect(replayed[0]?.command.type).toBe('closePage')
    expect(delivered.filter((e) => e.command.type === 'closePage').length).toBe(
      closeCountBeforeDrop
    )

    // The first close must also report closed once the page's saved row is already gone for this same placement.
    await expect(inFlightClose).resolves.toEqual({ closed: true })
    await Promise.resolve()
    expect(registry.getPlacement('page-a')).toBeUndefined()

    // A stale handle must still fail if a newer placement now owns the page id.
    const newerPage = await createPublishedPage(
      registry,
      pages,
      restored.lease,
      'page-a',
      syncSaved
    )
    expect(newerPage.placement.pageHostGeneration).not.toBe(pageA.placement.pageHostGeneration)
    await expect(retireRuntimeBrowserClientPage(host, pageA)).rejects.toThrow(
      'browser_page_placement_stale'
    )
    expect(pages.getPage('page-a')).toEqual(newerPage)

    detachA2()
    restored.release()
  })

  it('never retires a newer page when a late close answer for an older placement settles', async () => {
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, syncSaved } = createCloseHarness(registry, pages)

    const grantA = registry.attach(
      attachInput({ pairedDeviceId: 'device-a', connectionId: 'conn-a-1' })
    )
    const detachA1 = registry.attachCommandDelivery(grantA.lease, (event) => {
      queueMicrotask(() => settleCommand(registry, grantA.lease, event))
    })
    const oldPage = await createPublishedPage(registry, pages, grantA.lease, 'page-a', syncSaved)

    detachA1()
    grantA.disconnect()
    await expect(retireRuntimeBrowserClientPage(host, oldPage)).resolves.toEqual({ closed: true })

    const restored = registry.attach(
      attachInput({
        pairedDeviceId: 'device-a',
        connectionId: 'conn-a-2',
        pageInventory: [
          {
            authorityRuntimeId: registry.authorityRuntimeId,
            authorityEpoch: registry.authorityEpoch,
            browserHostClientId: grantA.lease.browserHostClientId,
            browserHostGeneration: grantA.lease.browserHostGeneration,
            pageHostGeneration: oldPage.placement.pageHostGeneration,
            browserPageId: 'page-a',
            browserProfileId: 'default',
            executionHostKey: 'native:runtime-owner:1',
            workspaceId: 'ws-1',
            state: 'active',
            currentUrl: 'https://example.test/page-a'
          }
        ]
      })
    )

    let replayedClose: BrowserClientHostCommandEvent | undefined
    const detachA2 = registry.attachCommandDelivery(restored.lease, (event) => {
      if (event.command.type === 'closePage') {
        replayedClose = event
        return
      }
      queueMicrotask(() => settleCommand(registry, restored.lease, event))
    })
    expect(replayedClose).toBeDefined()

    const unhandledRejections: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => {
      unhandledRejections.push(reason)
    }
    process.on('unhandledRejection', onUnhandledRejection)
    try {
      // Settle the old close synchronously, then retire the old placement and place a newer page
      // for the same id before the detached close's microtask continuation runs.
      settleCommand(registry, restored.lease, replayedClose!)
      const oldRetirement = registry.beginPageRetirement('page-a', registry.getPlacement('page-a')!)
      expect(registry.completePageRetirement(oldRetirement)).toBe(true)

      const newerPlacement = registry.placeClientPage('page-a', restored.lease.browserHostClientId)
      if (newerPlacement.kind !== 'client') {
        throw new Error('expected client placement')
      }
      expect(newerPlacement.pageHostGeneration).toBeGreaterThan(
        oldPage.placement.pageHostGeneration
      )
      const newerPage = pages.publishClientPage({
        browserPageId: 'page-a',
        workspaceId: 'ws-1',
        browserProfileId: 'default',
        executionHostKey: 'native:runtime-owner:1',
        placement: newerPlacement,
        pairedDeviceId: restored.lease.pairedDeviceId,
        url: 'https://example.test/page-a-new',
        loading: false,
        active: true
      })

      // Flush microtasks and a timer tick so the old close's .then handler runs and any unhandled rejection fires.
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandledRejections).toEqual([])
      expect(registry.getPlacement('page-a')).toEqual(newerPlacement)
      expect(pages.getPage('page-a')).toEqual(newerPage)
    } finally {
      process.off('unhandledRejection', onUnhandledRejection)
    }

    detachA2()
    restored.release()
  })

  it('releases all workspace page rows without throwing when an away page has an unanswered profile switch', async () => {
    const registry = makeRegistry(15_000)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page registry only uses a runtime as a WeakMap key.
    const runtimeKey = {} as RuntimeKey
    const pages = getRuntimeBrowserPageRegistry(runtimeKey)
    const { host, syncSaved, getSession } = createCloseHarness(registry, pages)

    const grantA = registry.attach(
      attachInput({
        pairedDeviceId: 'device-a',
        connectionId: 'conn-a-1',
        hostCapabilities: [...FULL_CAPABILITIES, BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY]
      })
    )
    const delivered: BrowserClientHostCommandEvent[] = []
    const detachA1 = registry.attachCommandDelivery(grantA.lease, (event) => {
      delivered.push(event)
      if (event.command.type === 'switchProfile') {
        return
      }
      queueMicrotask(() => settleCommand(registry, grantA.lease, event))
    })

    const page1 = await createPublishedPage(registry, pages, grantA.lease, 'page-1', syncSaved)
    const page2 = await createPublishedPage(registry, pages, grantA.lease, 'page-2', syncSaved)
    const page3 = await createPublishedPage(registry, pages, grantA.lease, 'page-3', syncSaved)
    expect(pages.everyPage('ws-1').map((p) => p.browserPageId)).toEqual([
      'page-1',
      'page-2',
      'page-3'
    ])

    const pendingSwitch = registry
      .switchClientPageProfile(
        {
          authorityRuntimeId: registry.authorityRuntimeId,
          authorityEpoch: registry.authorityEpoch,
          browserPageId: 'page-1',
          browserHostClientId: page1.placement.browserHostClientId,
          browserHostGeneration: page1.placement.browserHostGeneration,
          pageHostGeneration: page1.placement.pageHostGeneration
        },
        { id: 'profile-2', label: 'Work', scope: 'isolated' }
      )
      .catch(() => undefined)
    expect(
      delivered.some(
        (event) => event.browserPageId === 'page-1' && event.command.type === 'switchProfile'
      )
    ).toBe(true)

    detachA1()
    grantA.disconnect()

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let restored: ReturnType<BrowserHostLeaseRegistry['attach']> | undefined
    let detachA2: (() => void) | undefined
    try {
      expect(() =>
        closeClientHostedBrowserPagesForWorktree(
          runtimeKey,
          {
            hostLeases: registry,
            retireRuntimeOwnedBrowserSessionTab: host.retireRuntimeOwnedBrowserSessionTab
          },
          'ws-1'
        )
      ).not.toThrow()

      // Every page row is released synchronously before returning.
      expect(pages.everyPage('ws-1')).toEqual([])
      expect(pages.getPage('page-1')).toBeUndefined()
      expect(pages.getPage('page-2')).toBeUndefined()
      expect(pages.getPage('page-3')).toBeUndefined()
      expect(getSession().clientHostedBrowserPagesByWorktree?.['ws-1']).toBeUndefined()

      await Promise.resolve()
      await Promise.resolve()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[browser-host-lease] removed worktree could not close its client page:',
        expect.objectContaining({
          browserPageId: 'page-1',
          worktreeId: 'ws-1',
          error: expect.objectContaining({ message: 'browser_host_profile_switch_pending' })
        })
      )

      // The other two pages still queued their away closes for when the computer returns.
      restored = registry.attach(
        attachInput({
          pairedDeviceId: 'device-a',
          connectionId: 'conn-a-2',
          hostCapabilities: [...FULL_CAPABILITIES, BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY],
          pageInventory: [page1, page2, page3].map((page) => ({
            authorityRuntimeId: registry.authorityRuntimeId,
            authorityEpoch: registry.authorityEpoch,
            browserHostClientId: grantA.lease.browserHostClientId,
            browserHostGeneration: grantA.lease.browserHostGeneration,
            pageHostGeneration: page.placement.pageHostGeneration,
            browserPageId: page.browserPageId,
            browserProfileId: 'default',
            executionHostKey: 'native:runtime-owner:1',
            workspaceId: 'ws-1',
            state: 'active' as const,
            currentUrl: page.url
          }))
        })
      )
      const replayed: BrowserClientHostCommandEvent[] = []
      detachA2 = registry.attachCommandDelivery(restored.lease, (event) => {
        replayed.push(event)
      })
      expect(
        replayed
          .filter((event) => event.command.type === 'closePage')
          .map((event) => event.browserPageId)
      ).toEqual(['page-2', 'page-3'])
    } finally {
      warnSpy.mockRestore()
      detachA2?.()
      ;(restored ?? grantA).release()
      await pendingSwitch
    }
  })
})
