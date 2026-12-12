import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HostProfile } from '../../host-catalog/host-profile'
import { saveHostEdit } from '../../host-screen/identity/save-host-edit'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { RpcClientProvider, useRpcClientContext } from './client-context'
import type { ConnectionState } from './connection-state'
import { useHostClient } from './host-client-hooks'
import type { RpcClientContextValue } from './rpc-client-context-contract'
import { useAllHostClients } from './use-all-host-clients'

let storedHosts: HostProfile[] = []
let openCalls = 0
let lastOpenedEndpoint: string | null = null
let closeCalls = 0
let demandCalls = 0
let revivalCalls = 0
let lastHeld: boolean | null = null
let failNextLoad = false
let deferredLoad: { resolve: (hosts: HostProfile[]) => void } | null = null
let revivalListener: ((reason: 'app-resume' | 'network-change') => void) | null = null

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} }
}))
vi.mock('../../notifications/push-registration', () => ({ attachPushRegistration: () => () => {} }))
vi.mock('../../host-descriptors/host-descriptor-recorder', () => ({
  recordHostDescriptorFromStatus: () => {}
}))
vi.mock('./runtime-status-probe', () => ({ startRuntimeStatusProbe: () => () => {} }))
vi.mock('../../host-catalog/host-store', () => ({
  loadHosts: async () => {
    if (failNextLoad) {
      failNextLoad = false
      throw new Error('storage busy')
    }
    if (deferredLoad) {
      const gate = deferredLoad
      deferredLoad = null
      return new Promise<HostProfile[]>((resolve) => {
        gate.resolve = resolve
      })
    }
    return storedHosts
  },
  updateHostNameAndEndpoint: async (
    hostId: string,
    updates: { personalName?: string | null; endpoint?: string; autoConnect?: boolean }
  ) => {
    storedHosts = storedHosts.map((host) =>
      host.id !== hostId
        ? host
        : {
            ...host,
            ...(updates.personalName !== undefined
              ? { personalName: updates.personalName ?? undefined }
              : {}),
            ...(updates.endpoint !== undefined ? { endpoint: updates.endpoint } : {}),
            ...(updates.autoConnect !== undefined ? { autoConnect: updates.autoConnect } : {})
          }
    )
  }
}))
vi.mock('../../diagnostics/connection/connection-revival-triggers', () => ({
  subscribeConnectionRevivalTriggers: (
    listener: (reason: 'app-resume' | 'network-change') => void
  ) => {
    revivalListener = listener
    return () => {
      if (revivalListener === listener) {
        revivalListener = null
      }
    }
  }
}))
vi.mock('./host-logical-client', () => ({
  openHostLogicalClient: (profile: HostProfile): Partial<RpcClient> => {
    openCalls += 1
    lastOpenedEndpoint = profile.endpoint
    return {
      getState: () => 'connected',
      getReconnectAttempt: () => 0,
      getLastConnectedAt: () => 1000,
      onStateChange: () => () => {},
      notifyForeground: () => {
        revivalCalls += 1
      },
      setHeld: (held) => {
        lastHeld = held
      },
      notifyDemand: () => {
        demandCalls += 1
      },
      close: () => {
        closeCalls += 1
      }
    }
  }
}))

const host = (overrides: Partial<HostProfile> = {}): HostProfile => ({
  id: 'h1',
  name: 'Desk',
  endpoint: 'ws://192.0.2.10:6768',
  deviceToken: 'tok-1',
  publicKeyB64: 'pk-1',
  lastConnected: 100,
  ...overrides
})

let ctxRef: RpcClientContextValue | null = null
let passiveState: ConnectionState | null = null
let allClientIds: string[] = []
let renderer: ReactTestRenderer | undefined

const ContextProbe = () => ((ctxRef = useRpcClientContext()), null)
const PassiveTab = ({ hostId }: { hostId: string }) => (
  (passiveState = useHostClient(hostId, { passive: true }).state),
  null
)
const AllHostsTab = ({ hostIds }: { hostIds: string[] }) => (
  (allClientIds = useAllHostClients(hostIds).map((e) => e.hostId)),
  null
)
const ActiveHostScreen = ({ hostId }: { hostId: string }) => (useHostClient(hostId), null)

async function renderTree(children: ReturnType<typeof createElement>[]) {
  await act(async () => {
    const tree = createElement(RpcClientProvider, null, ...children)
    renderer = renderer ? (renderer.update(tree), renderer) : create(tree)
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function unmountTree() {
  if (!renderer) {
    return
  }
  await act(async () => {
    renderer?.unmount()
    await vi.advanceTimersByTimeAsync(0)
  })
  renderer = undefined
  ctxRef = null
  passiveState = null
  allClientIds = []
}

async function runSave(
  updates: Pick<Parameters<typeof saveHostEdit>[0], 'personalName' | 'endpoint' | 'autoConnect'>,
  advanceMs = 0
) {
  await act(async () => {
    await saveHostEdit({
      hostId: 'h1',
      ...updates,
      primeHosts: ctxRef!.primeHosts,
      refreshHostClient: ctxRef!.refreshHostClient
    })
    await vi.advanceTimersByTimeAsync(advanceMs)
  })
}

describe('RpcClientProvider autoConnect:false suppression and Edit save invariants', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    storedHosts = []
    openCalls = 0
    lastOpenedEndpoint = null
    closeCalls = 0
    demandCalls = 0
    revivalCalls = 0
    lastHeld = null
    failNextLoad = false
    deferredLoad = null
    revivalListener = null
    ctxRef = null
    passiveState = null
    allClientIds = []
  })

  afterEach(async () => {
    await unmountTree()
    vi.useRealTimers()
  })

  it('suppresses passive tabs, clears held retry after manual Connect, and closes disabled entries when the last active holder leaves', async () => {
    storedHosts = [host({ autoConnect: false })]
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(AllHostsTab, { key: 'all', hostIds: ['h1'] }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' })
    ])
    await act(async () => {
      revivalListener?.('app-resume')
      revivalListener?.('network-change')
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(openCalls).toBe(0)
    expect(allClientIds).toEqual([])
    expect(passiveState).toBe('disconnected')

    // Manual Connect with only passive holders must clear held retries as soon as one-shot manualDemand resolves.
    await act(async () => {
      await ctxRef!.forceReconnect!('h1')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(openCalls).toBe(1)
    expect(allClientIds).toEqual(['h1'])
    expect(lastHeld).toBe(false)

    // Subsequent passive mount and OS revival against the retained disabled host must not enable retries, kick demand, or redial.
    const demandBeforePassive = demandCalls
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(AllHostsTab, { key: 'all', hostIds: ['h1'] }),
      createElement(PassiveTab, { key: 'passive-2', hostId: 'h1' })
    ])
    await act(async () => {
      revivalListener?.('app-resume')
      revivalListener?.('network-change')
    })
    expect(lastHeld).toBe(false)
    expect(demandCalls).toBe(demandBeforePassive)
    expect(revivalCalls).toBe(0)

    // Fresh provider simulates relaunch: active open revives while mounted, then closes cleanly on unmount.
    await unmountTree()
    openCalls = 0
    closeCalls = 0
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(AllHostsTab, { key: 'all', hostIds: ['h1'] }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' }),
      createElement(ActiveHostScreen, { key: 'active', hostId: 'h1' })
    ])
    expect(openCalls).toBe(1)
    expect(lastHeld).toBe(true)
    await act(async () => {
      revivalListener?.('app-resume')
    })
    expect(revivalCalls).toBe(1)

    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(AllHostsTab, { key: 'all', hostIds: ['h1'] }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' })
    ])
    expect(closeCalls).toBe(1)
    expect(allClientIds).toEqual([])
    expect(passiveState).toBe('disconnected')
    await act(async () => {
      revivalListener?.('network-change')
      await vi.advanceTimersByTimeAsync(60_000)
    })
    expect(revivalCalls).toBe(1)
    expect(openCalls).toBe(1)

    // releaseAndCloseIfUnused also closes a disabled host when the last active holder leaves with passive holders left.
    const activeToken = {}
    const passiveToken = {}
    await act(async () => {
      ctxRef!.acquire('h1', activeToken, undefined, false)
      ctxRef!.acquire('h1', passiveToken, undefined, true)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(openCalls).toBe(2)
    await act(async () => {
      ctxRef!.releaseAndCloseIfUnused('h1', activeToken)
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(closeCalls).toBe(2)
    expect(ctxRef!.getKnownState('h1')).toBe('disconnected')
  })

  it('keeps disabled state across an endpoint-only Edit refresh with no Disconnect hold', async () => {
    storedHosts = [host({ autoConnect: false })]
    await renderTree([createElement(ContextProbe, { key: 'probe' })])
    await act(async () => {
      ctxRef!.primeHosts(storedHosts)
    })

    // Endpoint-only save forgets the primed endpoint (no keepActive, no disconnectHostClient hold).
    failNextLoad = true
    await runSave({ endpoint: 'ws://192.0.2.30:6768' })
    expect(ctxRef!.getKnownState('h1')).toBe('disconnected')

    // Mounting a passive consumer with a slow loadHosts must stay 'disconnected' and never dial.
    deferredLoad = { resolve: () => {} }
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' })
    ])
    expect(passiveState).toBe('disconnected')
    expect(openCalls).toBe(0)
  })

  it('preserves newer preference updates across in-flight active opens and overlapping endpoint/toggle saves', async () => {
    // 1. Toggle-off during a cold active loadHosts() must not be overwritten when the stale load resolves.
    storedHosts = [host({ autoConnect: true })]
    const activeLoadGate = { resolve: (_hosts: HostProfile[]) => {} }
    deferredLoad = activeLoadGate
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' }),
      createElement(ActiveHostScreen, { key: 'active', hostId: 'h1' })
    ])
    await act(async () => {
      ctxRef!.refreshHostClient('h1', { keepActive: true, autoConnect: false })
      activeLoadGate.resolve([host({ autoConnect: true })])
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(openCalls).toBe(1)
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' })
    ])
    expect(closeCalls).toBe(1)
    expect(ctxRef!.getKnownState('h1')).toBe('disconnected')

    // 2. Rename-only save keeps #70108 Disconnect hold; re-enable applies even if re-prime fails.
    await unmountTree()
    openCalls = 0
    closeCalls = 0
    storedHosts = [host({ autoConnect: true })]
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(AllHostsTab, { key: 'all', hostIds: ['h1'] })
    ])
    await act(async () => {
      ctxRef!.disconnectHostClient('h1')
      await vi.advanceTimersByTimeAsync(0)
    })
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(AllHostsTab, { key: 'all', hostIds: ['h1'] }),
      createElement(PassiveTab, { key: 'edit', hostId: 'h1' })
    ])
    await runSave({ personalName: 'Desk Renamed' }, 60_000)
    expect(openCalls).toBe(1)
    expect(ctxRef!.getKnownState('h1')).toBe('disconnected')

    ctxRef!.primeHosts([host({ autoConnect: false })])
    failNextLoad = true
    await runSave({ autoConnect: true })
    expect(openCalls).toBe(2)
    expect(allClientIds).toEqual(['h1'])

    // 3. Overlapping saves: slow Save 1 (endpoint B) + fast Save 2 (autoConnect: true) applies both B and autoConnect: true.
    const slowEndpointReload = { resolve: (_hosts: HostProfile[]) => {} }
    deferredLoad = slowEndpointReload
    let endpointSave!: Promise<void>
    await act(async () => {
      endpointSave = saveHostEdit({
        hostId: 'h1',
        endpoint: 'ws://192.0.2.40:6768',
        primeHosts: ctxRef!.primeHosts,
        refreshHostClient: ctxRef!.refreshHostClient
      })
      await vi.advanceTimersByTimeAsync(0)
    })
    await runSave({ autoConnect: true })
    await act(async () => {
      slowEndpointReload.resolve([host({ endpoint: 'ws://192.0.2.40:6768', autoConnect: false })])
      await endpointSave
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(lastOpenedEndpoint).toBe('ws://192.0.2.40:6768')
    expect(allClientIds).toEqual(['h1'])

    // 4. Overlapping saves: slow Save 1 (autoConnect: true) + fast Save 2 (autoConnect: false) must not reopen or overwrite cache.
    const opensBeforeOverlap = openCalls
    const slowEnableReload = { resolve: (_hosts: HostProfile[]) => {} }
    deferredLoad = slowEnableReload
    let enableSave!: Promise<void>
    await act(async () => {
      enableSave = saveHostEdit({
        hostId: 'h1',
        autoConnect: true,
        primeHosts: ctxRef!.primeHosts,
        refreshHostClient: ctxRef!.refreshHostClient
      })
      await vi.advanceTimersByTimeAsync(0)
    })
    await runSave({ autoConnect: false })
    expect(allClientIds).toEqual([])
    await act(async () => {
      slowEnableReload.resolve([host({ autoConnect: true })])
      await enableSave
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(openCalls).toBe(opensBeforeOverlap)
    expect(ctxRef!.getKnownState('h1')).toBe('disconnected')

    // 5. Cancelling a pending active open notifies passive observers 'disconnected' and ignores stale loadHosts writes.
    await unmountTree()
    openCalls = 0
    storedHosts = [host({ autoConnect: true })]
    const cancelGate = { resolve: (_hosts: HostProfile[]) => {} }
    deferredLoad = cancelGate
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' }),
      createElement(ActiveHostScreen, { key: 'active', hostId: 'h1' })
    ])
    expect(passiveState).toBe('connecting')
    await act(async () => {
      ctxRef!.primeHosts([host({ autoConnect: false })])
    })
    await renderTree([
      createElement(ContextProbe, { key: 'probe' }),
      createElement(PassiveTab, { key: 'passive', hostId: 'h1' })
    ])
    expect(passiveState).toBe('disconnected')
    await act(async () => {
      cancelGate.resolve([host({ autoConnect: true })])
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(openCalls).toBe(0)
    expect(ctxRef!.getKnownState('h1')).toBe('disconnected')
  })
})
