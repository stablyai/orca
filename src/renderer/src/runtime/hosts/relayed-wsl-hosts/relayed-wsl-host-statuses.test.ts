import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { hostCapabilitiesFrom } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  publishProbedRelayedWslHostStatuses,
  relayedWslHostStatusStoreOf,
  syncRelayedWslHostStatuses
} from './relayed-wsl-host-statuses'
import { refreshRelayedWslHosts, setRelayedWslHostStatusStore } from './relayed-wsl-host-catalog'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { lastVerifiedRuntimeStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  RUNTIME_CAPABILITY_STATUS_TTL_MS,
  clearRuntimeCompatibilityCache,
  compatibilityEntry,
  notifyRuntimeCompatibilityStatusChanged,
  rememberRuntimeEnvironmentCompatibility
} from '@/runtime/rpc/compatibility/runtime-compatibility-cache'

const appStore = () => relayedWslHostStatusStoreOf(useAppStore.getState)

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const view: RelayedWslHostView = {
  environmentId: relayedId,
  pairedEnvironmentId: 'windows',
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}
const status: RuntimeStatus = {
  runtimeId: 'wsl-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  hostPlatform: 'linux',
  capabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}
const capabilities = () =>
  hostCapabilitiesFrom(readRuntimeStatuses(), toRuntimeExecutionHostId(relayedId))

afterEach(() => {
  vi.unstubAllGlobals()
  setRelayedWslHostStatusStore(null)
  setRelayedWslHosts([])
  clearRuntimeCompatibilityCache()
})

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
})

describe('a paired machine’s relayed WSL host status', () => {
  it('gives Chat the host’s own capabilities once its machine lists it, across catalog reads', async () => {
    expect(capabilities()).toBeNull()
    await syncRelayedWslHostStatuses([view], appStore(), async () => status)
    expect(capabilities()).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
    expect(capabilities()).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    // Its machine unpaired: the host goes with it.
    useAppStore.getState().setRuntimeEnvironments([])
    expect(capabilities()).toBeNull()
  })

  it('drops a host its machine no longer lists, and never reads a stopped or outdated one', async () => {
    await syncRelayedWslHostStatuses([view], appStore(), async () => status)
    const read = vi.fn(async () => status)
    await syncRelayedWslHostStatuses(
      [{ ...view, environmentId: `${relayedId}x`, stopped: true }],
      appStore(),
      read
    )
    expect(capabilities()).toBeNull()
    await syncRelayedWslHostStatuses([{ ...view, needsUpdate: true }], appStore(), read)
    expect(read).not.toHaveBeenCalled()
  })

  it('never reads a host its machine stopped idle, since the read would wake it', async () => {
    const read = vi.fn(async () => status)
    await syncRelayedWslHostStatuses([{ ...view, idle: true }], appStore(), read)
    expect(read).not.toHaveBeenCalled()
  })

  it('takes a restarted host’s runtime from a call’s own status probe, before the next list read', async () => {
    await syncRelayedWslHostStatuses([view], appStore(), async () => status)
    setRelayedWslHosts([view])
    const stop = publishProbedRelayedWslHostStatuses(appStore())
    const restarted = { ...status, runtimeId: 'wsl-restarted' }
    rememberRuntimeEnvironmentCompatibility(relayedId, compatibilityEntry(restarted))
    stop()
    const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(relayedId)
    expect(lastVerifiedRuntimeStatus(entry)?.runtimeId).toBe('wsl-restarted')
  })

  it('reads each listed host’s status whenever its machine’s list is read', async () => {
    let machines = [{ pairedEnvironmentId: 'windows', hosts: [view] }]
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          listRelayedWslHosts: async () => machines,
          call: async () => ({ id: 'status.get', ok: true, result: status, _meta: {} })
        }
      }
    })
    setRelayedWslHostStatusStore(appStore())
    await refreshRelayedWslHosts()
    await vi.waitFor(() =>
      expect(capabilities()).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    )
    // The catalog is module state: a shared test worker's next file must not see this host.
    machines = []
    await refreshRelayedWslHosts()
  })
  it('shares one status read among catalog loads while the host stays followable', async () => {
    const store = appStore()
    const publish = vi.spyOn(store, 'publish')
    const answer = Promise.withResolvers<RuntimeStatus | null>()
    const read = vi.fn(() => answer.promise)
    const first = syncRelayedWslHostStatuses([view], store, read)
    // A second load lists it while the first load's read is still out.
    const second = syncRelayedWslHostStatuses([view], store, read)
    answer.resolve(status)
    await Promise.all([first, second])
    // A third lists it after the answer.
    await syncRelayedWslHostStatuses([view], store, read)
    expect(read).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(capabilities()).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
  })

  it('reads the host again once anything says its answer may be out of date', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const store = appStore()
      const read = vi.fn(async (): Promise<RuntimeStatus | null> => status)
      await syncRelayedWslHostStatuses([view], store, read)
      // A list read because something changed.
      await syncRelayedWslHostStatuses([view], store, read, { fresh: true })
      expect(read).toHaveBeenCalledTimes(2)
      // Its machine listed it stopped in between: it may have come back restarted.
      await syncRelayedWslHostStatuses([{ ...view, stopped: true }], store, read)
      await syncRelayedWslHostStatuses([view], store, read)
      expect(read).toHaveBeenCalledTimes(3)
      // Its entry no longer holds the answer.
      useAppStore.getState().clearRuntimeEnvironmentStatus(relayedId)
      await syncRelayedWslHostStatuses([view], store, read)
      expect(read).toHaveBeenCalledTimes(4)
      // A call's own probe to it failed since: only a new answer clears that.
      rememberRuntimeEnvironmentCompatibility(relayedId, {
        ...compatibilityEntry(),
        failedAt: Date.now()
      })
      await syncRelayedWslHostStatuses([view], store, read)
      expect(read).toHaveBeenCalledTimes(5)
      // The answer is older than a call's own probe would trust.
      vi.advanceTimersByTime(RUNTIME_CAPABILITY_STATUS_TTL_MS)
      await syncRelayedWslHostStatuses([view], store, read)
      expect(read).toHaveBeenCalledTimes(6)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the newer read’s answer when an older read answers after it', async () => {
    const store = appStore()
    const older = Promise.withResolvers<RuntimeStatus | null>()
    const first = syncRelayedWslHostStatuses([view], store, () => older.promise)
    const restarted = { ...status, runtimeId: 'wsl-restarted' }
    await syncRelayedWslHostStatuses([view], store, async () => restarted, { fresh: true })
    older.resolve(status)
    await first
    const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(relayedId)
    expect(lastVerifiedRuntimeStatus(entry)?.runtimeId).toBe('wsl-restarted')
  })

  it('keeps a call’s probe answer when a list’s read sent before it answers after', async () => {
    const store = appStore()
    setRelayedWslHosts([view])
    const stop = publishProbedRelayedWslHostStatuses(store)
    const older = Promise.withResolvers<RuntimeStatus | null>()
    const read = vi.fn(() => older.promise)
    const first = syncRelayedWslHostStatuses([view], store, read)
    const restarted = { ...status, runtimeId: 'wsl-restarted' }
    rememberRuntimeEnvironmentCompatibility(relayedId, compatibilityEntry(restarted))
    older.resolve(status)
    await first
    // The next catalog load takes the probe's answer as the host's.
    await syncRelayedWslHostStatuses([view], store, read)
    stop()
    const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(relayedId)
    expect(lastVerifiedRuntimeStatus(entry)?.runtimeId).toBe('wsl-restarted')
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('keeps a newer list read when a late probe repeats an answer already published', async () => {
    const store = appStore()
    setRelayedWslHosts([view])
    const stop = publishProbedRelayedWslHostStatuses(store)
    rememberRuntimeEnvironmentCompatibility(relayedId, compatibilityEntry(status))
    const newer = Promise.withResolvers<RuntimeStatus | null>()
    const fresh = syncRelayedWslHostStatuses([view], store, () => newer.promise, { fresh: true })
    notifyRuntimeCompatibilityStatusChanged(relayedId)
    newer.resolve({ ...status, runtimeId: 'wsl-restarted' })
    await fresh
    stop()
    const entry = useAppStore.getState().runtimeStatusByEnvironmentId.get(relayedId)
    expect(lastVerifiedRuntimeStatus(entry)?.runtimeId).toBe('wsl-restarted')
  })

  it('asks again on the next list read after a failed status read', async () => {
    const store = appStore()
    const read = vi.fn(async (): Promise<RuntimeStatus | null> => null)
    await syncRelayedWslHostStatuses([view], store, read)
    await syncRelayedWslHostStatuses([view], store, read)
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('counts a paired machine as connected only once it answers', () => {
    expect(appStore().machineConnected('windows')).toBe(false)
    useAppStore.getState().setRuntimeEnvironmentStatus('windows', {
      status: { ...status, runtimeId: 'win' },
      checkedAt: 1
    })
    expect(appStore().machineConnected('windows')).toBe(true)
  })
})
