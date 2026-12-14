import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  refreshRelayedWslHosts,
  relistRelayedWslHostAfterRefusal,
  relistRelayedWslHostAfterWake,
  setRelayedWslHostStatusStore
} from './relayed-wsl-host-catalog'

let machineConnected = true

const view: RelayedWslHostView = {
  environmentId: toRelayedWslHostEnvironmentId({
    pairedEnvironmentId: 'windows',
    hostEnvironmentId: 'wsl-ubuntu'
  }),
  pairedEnvironmentId: 'windows',
  pairedName: 'hostbox',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}

beforeEach(() => {
  machineConnected = true
  setRelayedWslHostStatusStore({
    statusIds: () => [],
    answered: () => false,
    publish: () => {},
    clear: () => {},
    machineConnected: () => machineConnected
  })
})

afterEach(async () => {
  setRelayedWslHostStatusStore(null)
  // The catalog is module state: a shared test worker's next file must start empty.
  vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: async () => [] } } })
  await refreshRelayedWslHosts()
  vi.unstubAllGlobals()
  setRelayedWslHosts([])
})

describe('re-reading the host list after a relayed WSL host is refused', () => {
  it('re-reads once while the machine keeps listing its down host the same way, then re-arms', async () => {
    let hosts = [view]
    const list = vi.fn(async () => [{ pairedEnvironmentId: 'windows', hosts }])
    vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: list } } })
    setRelayedWslHosts([view])
    const refuse = async () => {
      await relistRelayedWslHostAfterRefusal(view.environmentId)
    }
    await refuse()
    expect(list).toHaveBeenCalledTimes(1)
    // The machine still lists it as ready: later refusals don't read the list again.
    await refuse()
    await refuse()
    expect(list).toHaveBeenCalledTimes(1)
    // It lists the host stopped, then ready again: a new refusal reads once more.
    hosts = [{ ...view, stopped: true }]
    await refreshRelayedWslHosts()
    hosts = [view]
    await refreshRelayedWslHosts()
    await refuse()
    expect(list).toHaveBeenCalledTimes(4)
  })
  it('reads nothing while the machine is offline or already lists the host as down', async () => {
    const list = vi.fn(async () => [{ pairedEnvironmentId: 'windows', hosts: [view] }])
    vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: list } } })
    // This client's own "isn't connected" refusal: a list read now would drop the host.
    machineConnected = false
    setRelayedWslHosts([view])
    expect(relistRelayedWslHostAfterRefusal(view.environmentId)).toBeNull()
    // The machine already says why it can't reach the host: reading again adds nothing.
    machineConnected = true
    setRelayedWslHosts([{ ...view, stopped: true }])
    expect(relistRelayedWslHostAfterRefusal(view.environmentId)).toBeNull()
    setRelayedWslHosts([{ ...view, relay: 'unavailable' }])
    expect(relistRelayedWslHostAfterRefusal(view.environmentId)).toBeNull()
    expect(list).not.toHaveBeenCalled()
  })
})

describe('re-reading the host list after a person’s call woke an idle host', () => {
  it('re-reads once, so its streams and bots follow it awake; an awake host costs no read', async () => {
    const list = vi.fn(async () => [{ pairedEnvironmentId: 'windows', hosts: [view] }])
    vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: list } } })
    setRelayedWslHosts([view])
    expect(relistRelayedWslHostAfterWake(view.environmentId)).toBeNull()
    setRelayedWslHosts([{ ...view, idle: true }])
    await relistRelayedWslHostAfterWake(view.environmentId)
    expect(relistRelayedWslHostAfterWake(view.environmentId)).toBeNull()
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('still re-reads after a wake when a refused automatic call already re-read the same listing', async () => {
    // Asleep at startup: an automatic call was refused and re-read the list, which still says idle.
    const asleep = { ...view, idle: true as const }
    let hosts: RelayedWslHostView[] = [asleep]
    const list = vi.fn(async () => [{ pairedEnvironmentId: 'windows', hosts }])
    vi.stubGlobal('window', { api: { runtimeEnvironments: { listRelayedWslHosts: list } } })
    setRelayedWslHosts([asleep])
    await relistRelayedWslHostAfterRefusal(view.environmentId)
    expect(list).toHaveBeenCalledTimes(1)
    // A person's Wake answered: the host runs now, and only a fresh list read says so.
    hosts = [view]
    await relistRelayedWslHostAfterWake(view.environmentId)
    expect(list).toHaveBeenCalledTimes(2)
  })
})
