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

  type Lease = ReturnType<BrowserHostLeaseRegistry['attach']>['lease']

  const savedIds = (getSession: () => WorkspaceSessionState) =>
    getSession().clientHostedBrowserPagesByWorktree?.['ws-1']?.map((r) => r.browserPageId)

  const pageAuthority = (
    registry: BrowserHostLeaseRegistry,
    page: {
      browserPageId: string
      placement: {
        browserHostClientId: string
        browserHostGeneration: number
        pageHostGeneration: number
      }
    }
  ) => ({
    authorityRuntimeId: registry.authorityRuntimeId,
    authorityEpoch: registry.authorityEpoch,
    browserPageId: page.browserPageId,
    browserHostClientId: page.placement.browserHostClientId,
    browserHostGeneration: page.placement.browserHostGeneration,
    pageHostGeneration: page.placement.pageHostGeneration
  })

  function attachSettling(
    registry: BrowserHostLeaseRegistry,
    pairedDeviceId: string,
    connectionId: string,
    options: {
      overrides?: Partial<Parameters<BrowserHostLeaseRegistry['attach']>[0]>
      onEvent?: (event: BrowserClientHostCommandEvent) => boolean | void
    } = {}
  ) {
    const grant = registry.attach(
      attachInput({ pairedDeviceId, connectionId, ...options.overrides })
    )
    const delivered: BrowserClientHostCommandEvent[] = []
    const detach = registry.attachCommandDelivery(grant.lease, (event) => {
      delivered.push(event)
      if (options.onEvent?.(event) === false) {
        return
      }
      queueMicrotask(() => settleCommand(registry, grant.lease, event))
    })
    return { grant, delivered, detach }
  }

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
    const syncSaved = (worktreeId: string) =>
      persistClientHostedBrowserPages(
        {
          getWorkspaceSession: () => session,
          setWorkspaceSession: (_id, next) => {
            session = next
          }
        },
        pages.everyPage(worktreeId),
        worktreeId
      )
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
    const publish = async (lease: Lease, browserPageId: string) => {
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
    return { host, publish, getSession: () => session }
  }

  function settleCommand(
    registry: BrowserHostLeaseRegistry,
    lease: Lease,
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

  function activePageInventory(
    registry: BrowserHostLeaseRegistry,
    lease: Lease,
    pageHostGeneration: number,
    browserPageId = 'page-a'
  ) {
    return {
      authorityRuntimeId: registry.authorityRuntimeId,
      authorityEpoch: registry.authorityEpoch,
      browserHostClientId: lease.browserHostClientId,
      browserHostGeneration: lease.browserHostGeneration,
      pageHostGeneration,
      browserPageId,
      browserProfileId: 'default',
      executionHostKey: 'native:runtime-owner:1',
      workspaceId: 'ws-1',
      state: 'active' as const,
      currentUrl: `https://example.test/${browserPageId}`
    }
  }

  async function assertAwayWorktreeRemoval(
    registry: BrowserHostLeaseRegistry,
    runtimeKey: RuntimeKey,
    pages: RuntimeBrowserPageRegistry,
    harness: ReturnType<typeof createCloseHarness>,
    grant: ReturnType<BrowserHostLeaseRegistry['attach']>,
    allPages: readonly { browserPageId: string; placement: { pageHostGeneration: number } }[],
    warnPageId: string,
    warnError: string,
    replayedCloseIds: readonly string[],
    overrides?: Partial<Parameters<BrowserHostLeaseRegistry['attach']>[0]>
  ) {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let restoredRef: ReturnType<BrowserHostLeaseRegistry['attach']> | undefined
    let detach: (() => void) | undefined
    try {
      expect(() =>
        closeClientHostedBrowserPagesForWorktree(
          runtimeKey,
          {
            hostLeases: registry,
            retireRuntimeOwnedBrowserSessionTab: harness.host.retireRuntimeOwnedBrowserSessionTab
          },
          'ws-1'
        )
      ).not.toThrow()
      expect(pages.everyPage('ws-1')).toEqual([])
      expect(allPages.every((p) => !pages.getPage(p.browserPageId))).toBe(true)
      expect(savedIds(harness.getSession)).toBeUndefined()
      await Promise.resolve()
      await Promise.resolve()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[browser-host-lease] removed worktree could not close its client page:',
        expect.objectContaining({
          browserPageId: warnPageId,
          worktreeId: 'ws-1',
          error: expect.objectContaining({ message: warnError })
        })
      )
      const restored = registry.attach(
        attachInput({
          pairedDeviceId: grant.lease.pairedDeviceId,
          connectionId: 'conn-2',
          pageInventory: allPages.map((p) =>
            activePageInventory(
              registry,
              grant.lease,
              p.placement.pageHostGeneration,
              p.browserPageId
            )
          ),
          ...overrides
        })
      )
      const replayed: BrowserClientHostCommandEvent[] = []
      detach = registry.attachCommandDelivery(restored.lease, (event) => {
        replayed.push(event)
      })
      restoredRef = restored
      expect(
        replayed.filter((e) => e.command.type === 'closePage').map((e) => e.browserPageId)
      ).toEqual(replayedCloseIds)
    } finally {
      warnSpy.mockRestore()
      detach?.()
      ;(restoredRef ?? grant).release()
    }
  }

  it('closes during reconnect grace, removes the saved row across rehydrate, and leaves a second device untouched', async () => {
    vi.useFakeTimers()
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, publish, getSession } = createCloseHarness(registry, pages)
    const { grant: grantA, detach: detachA } = attachSettling(registry, 'device-a', 'conn-a')
    const {
      grant: grantB,
      delivered: deliveredB,
      detach: detachB
    } = attachSettling(registry, 'device-b', 'conn-b')

    const pageA = await publish(grantA.lease, 'page-a')
    const pageB = await publish(grantB.lease, 'page-b')
    expect(savedIds(getSession)).toEqual(['page-a', 'page-b'])

    // Device A drops into reconnect grace; no replacement attach occurs.
    detachA()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(savedIds(getSession)).toEqual(['page-b'])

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
    const navB = registry.issueClientPageCommand(pageAuthority(registry, pageB), {
      type: 'navigate',
      url: 'https://example.test/still-live'
    })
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

  it('replays the queued close once when the same device returns and leaves state untouched if a second overlapping close errors', async () => {
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, publish, getSession } = createCloseHarness(registry, pages)
    const { grant: grantA, detach: detachA1 } = attachSettling(registry, 'device-a', 'conn-a-1')
    const pageA = await publish(grantA.lease, 'page-a')

    detachA1()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(savedIds(getSession)).toBeUndefined()
    expect(registry.getPlacement('page-a')).toEqual(pageA.placement)

    // An overlapping close that captured pageA before retirement errors without touching the queued close, placement, or removed row.
    await expect(retireRuntimeBrowserClientPage(host, pageA)).rejects.toThrow(
      'browser_host_command_page_terminal'
    )
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(savedIds(getSession)).toBeUndefined()
    expect(registry.getPlacement('page-a')).toEqual(pageA.placement)

    const {
      grant: restored,
      delivered: replayed,
      detach: detachA2
    } = attachSettling(registry, 'device-a', 'conn-a-2', {
      overrides: {
        pageInventory: [
          activePageInventory(registry, grantA.lease, pageA.placement.pageHostGeneration)
        ]
      }
    })
    expect(restored.lease.browserHostGeneration).toBe(grantA.lease.browserHostGeneration)
    expect(replayed).toHaveLength(1)
    expect(replayed[0]).toMatchObject({
      browserPageId: 'page-a',
      commandSequence: 2,
      command: { type: 'closePage' }
    })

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
    const { host, publish } = createCloseHarness(registry, pages)
    const { grant: grantA, detach: detachA1 } = attachSettling(registry, 'device-a', 'conn-a-1')
    const pageA = await publish(grantA.lease, 'page-a')

    detachA1()
    grantA.disconnect()
    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })

    // Fresh desktop reconnects inside grace with an empty inventory.
    const {
      grant: restored,
      delivered: replayed,
      detach: detachA2
    } = attachSettling(registry, 'device-a', 'conn-a-fresh', { overrides: { pageInventory: [] } })
    expect(restored.lease.browserHostGeneration).toBe(grantA.lease.browserHostGeneration)
    expect(registry.getPlacement('page-a')).toBeUndefined()
    expect(registry.getClientPageExecutionHostKey('page-a')).toBeUndefined()
    expect(replayed).toEqual([])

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

  it('refuses a second close while a live close waits across disconnect, closes after 15 seconds, and releases every row on workspace removal', async () => {
    vi.useFakeTimers()
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, publish, getSession } = createCloseHarness(registry, pages)
    let closeMode: 'refuse' | 'hold' = 'refuse'
    const { grant: grantA, detach: detachA1 } = attachSettling(registry, 'device-a', 'conn-a-1', {
      onEvent: (event) => {
        if (event.command.type !== 'closePage') {
          return
        }
        if (closeMode === 'refuse') {
          queueMicrotask(() =>
            settleCommand(registry, grantA.lease, event, {
              status: 'failed',
              errorCode: 'browser_close_refused'
            })
          )
        }
        return false
      }
    })
    const pageA = await publish(grantA.lease, 'page-a')

    // Live refusal reaches the user and leaves the page and saved row intact.
    await expect(retireRuntimeBrowserClientPage(host, pageA)).rejects.toThrow(
      'browser_close_refused'
    )
    expect(pages.getPage('page-a')).toBeDefined()
    expect(registry.getPlacement('page-a')).toEqual(pageA.placement)
    expect(savedIds(getSession)).toEqual(['page-a'])

    // A live close is already waiting when the computer drops; a second close is refused and leaves the row intact.
    closeMode = 'hold'
    const inFlightClose = retireRuntimeBrowserClientPage(host, pageA)
    inFlightClose.catch(() => undefined)
    await Promise.resolve()
    detachA1()
    grantA.disconnect()

    await expect(retireRuntimeBrowserClientPage(host, pageA)).rejects.toThrow(
      'browser_host_command_page_terminal'
    )
    expect(pages.getPage('page-a')).toEqual(pageA)
    expect(registry.getPlacement('page-a')).toEqual(pageA.placement)
    expect(savedIds(getSession)).toEqual(['page-a'])

    // After the 15-second grace period fences the lease, the retained tab closes normally.
    await vi.advanceTimersByTimeAsync(15_000)
    await expect(grantA.whenFenced).resolves.toBe('released')
    await expect(inFlightClose).rejects.toThrow('browser_host_command_outcome_unknown')
    expect(registry.getPlacement('page-a')).toBeUndefined()
    expect(pages.getPage('page-a')).toEqual(pageA)

    await expect(retireRuntimeBrowserClientPage(host, pageA)).resolves.toEqual({ closed: true })
    expect(pages.getPage('page-a')).toBeUndefined()
    expect(savedIds(getSession)).toBeUndefined()

    // Removing the workspace while a live close is waiting across disconnect still releases every row.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the page registry only uses a runtime as a WeakMap key.
    const runtimeKey = {} as RuntimeKey
    const wsPages = getRuntimeBrowserPageRegistry(runtimeKey)
    const wsHarness = createCloseHarness(registry, wsPages)
    const { grant: grantB, detach: detachB1 } = attachSettling(registry, 'device-b', 'conn-b-1', {
      onEvent: (event) => (event.command.type === 'closePage' ? false : undefined)
    })
    const wsPage1 = await wsHarness.publish(grantB.lease, 'ws-page-1')
    const wsPage2 = await wsHarness.publish(grantB.lease, 'ws-page-2')
    const wsInFlightClose = retireRuntimeBrowserClientPage(wsHarness.host, wsPage1)
    wsInFlightClose.catch(() => undefined)
    await Promise.resolve()
    detachB1()
    grantB.disconnect()

    try {
      await assertAwayWorktreeRemoval(
        registry,
        runtimeKey,
        wsPages,
        wsHarness,
        grantB,
        [wsPage1, wsPage2],
        'ws-page-1',
        'browser_host_command_page_terminal',
        ['ws-page-1', 'ws-page-2']
      )
    } finally {
      await wsInFlightClose.catch(() => undefined)
    }
  })

  it('never retires a newer page when a late close answer for an older placement settles', async () => {
    const registry = makeRegistry(15_000)
    const pages = new RuntimeBrowserPageRegistry()
    const { host, publish } = createCloseHarness(registry, pages)
    const { grant: grantA, detach: detachA1 } = attachSettling(registry, 'device-a', 'conn-a-1')
    const oldPage = await publish(grantA.lease, 'page-a')

    detachA1()
    grantA.disconnect()
    await expect(retireRuntimeBrowserClientPage(host, oldPage)).resolves.toEqual({ closed: true })

    let replayedClose: BrowserClientHostCommandEvent | undefined
    const { grant: restored, detach: detachA2 } = attachSettling(registry, 'device-a', 'conn-a-2', {
      overrides: {
        pageInventory: [
          activePageInventory(registry, grantA.lease, oldPage.placement.pageHostGeneration)
        ]
      },
      onEvent: (event) => {
        if (event.command.type === 'closePage') {
          replayedClose = event
          return false
        }
        return true
      }
    })
    expect(replayedClose).toBeDefined()

    const unhandledRejections: unknown[] = []
    const onUnhandledRejection = (reason: unknown) => unhandledRejections.push(reason)
    process.on('unhandledRejection', onUnhandledRejection)
    try {
      const nextGeneration = oldPage.placement.pageHostGeneration + 1
      const {
        state: _s,
        currentUrl: _u,
        ...base
      } = activePageInventory(registry, restored.lease, nextGeneration)
      const newerIntent = { ...base, url: 'https://example.test/page-a-new' }
      await registry.adoptClientPages(
        restored.lease,
        [{ ...newerIntent, pageHostGeneration: oldPage.placement.pageHostGeneration }],
        { maxConcurrency: 0 }
      )
      let grantHeldOnAdopt = false
      const grantAdoption = registry.adoptClientPages(restored.lease, [newerIntent], {
        onAdopted: () => {
          grantHeldOnAdopt =
            registry.getClientPageExecutionHostKey('page-a') === 'native:runtime-owner:1'
        }
      })

      let newerPlacement: ReturnType<BrowserHostLeaseRegistry['placeClientPage']> | undefined
      let newerPage: ReturnType<RuntimeBrowserPageRegistry['publishClientPage']> | undefined
      queueMicrotask(() => {
        settleCommand(registry, restored.lease, replayedClose!)
        expect(
          registry.completePageRetirement(
            registry.beginPageRetirement('page-a', registry.getPlacement('page-a')!)
          )
        ).toBe(true)
        newerPlacement = registry.placeClientPage('page-a', restored.lease.browserHostClientId)
        if (newerPlacement.kind !== 'client') {
          throw new Error('expected client placement')
        }
        expect(newerPlacement.pageHostGeneration).toBe(nextGeneration)
        newerPage = pages.publishClientPage({
          browserPageId: 'page-a',
          workspaceId: 'ws-1',
          browserProfileId: 'default',
          executionHostKey: 'native:runtime-owner:1',
          placement: newerPlacement,
          pairedDeviceId: restored.lease.pairedDeviceId,
          url: newerIntent.url,
          loading: false,
          active: true
        })
      })

      expect(await grantAdoption).toEqual(['page-a'])
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(grantHeldOnAdopt).toBe(true)
      expect(unhandledRejections).toEqual([])
      expect(registry.getPlacement('page-a')).toEqual(newerPlacement)
      expect(registry.getClientPageExecutionHostKey('page-a')).toBe('native:runtime-owner:1')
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
    const harness = createCloseHarness(registry, pages)
    const caps = [...FULL_CAPABILITIES, BROWSER_CLIENT_PROFILE_SWITCH_CAPABILITY]
    const {
      grant: grantA,
      delivered,
      detach: detachA1
    } = attachSettling(registry, 'device-a', 'conn-a-1', {
      overrides: { hostCapabilities: caps },
      onEvent: (event) => (event.command.type === 'switchProfile' ? false : undefined)
    })

    const [page1, page2, page3] = [
      await harness.publish(grantA.lease, 'page-1'),
      await harness.publish(grantA.lease, 'page-2'),
      await harness.publish(grantA.lease, 'page-3')
    ]
    const pendingSwitch = registry
      .switchClientPageProfile(pageAuthority(registry, page1), {
        id: 'profile-2',
        label: 'Work',
        scope: 'isolated'
      })
      .catch(() => undefined)
    expect(
      delivered.some((e) => e.browserPageId === 'page-1' && e.command.type === 'switchProfile')
    ).toBe(true)
    detachA1()
    grantA.disconnect()
    await assertAwayWorktreeRemoval(
      registry,
      runtimeKey,
      pages,
      harness,
      grantA,
      [page1, page2, page3],
      'page-1',
      'browser_host_profile_switch_pending',
      ['page-2', 'page-3'],
      { hostCapabilities: caps }
    )
    await pendingSwitch
  })
})
