// A relayed WSL host reads "<distro> on <machine>" wherever hosts are labelled; a too-old one is never read.
import { afterEach, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  annotateRelayedWslHosts,
  setRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { ExecutionHostRegistryEntry } from '../../../../../shared/execution-host/execution-host-registry-entry'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '../display/execution-host-display-label'
import { loadableRelayedWslHostIds } from './relayed-wsl-host-catalog'

afterEach(() => setRelayedWslHosts([]))

const view = (distro: string, needsUpdate = false): RelayedWslHostView => ({
  environmentId: `relayed-wsl:win:${distro}`,
  pairedEnvironmentId: 'win',
  pairedName: 'Windows',
  label: distro,
  distro,
  relay: 'ready',
  ...(needsUpdate ? { needsUpdate: true as const } : {})
})
const views = [view('Ubuntu'), view('Debian', true)]

it('names a relayed WSL host after its distro and machine, as every host label reads it', () => {
  setRelayedWslHosts(views)
  useAppStore.setState({
    runtimeEnvironments: [
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the label reads only id and name.
      { id: 'win', name: 'Desk PC' } as never
    ]
  })
  const label = selectExecutionHostDisplayLabel(
    useAppStore.getState(),
    toRuntimeExecutionHostId(views[0]!.environmentId)
  )
  expect(label).toBe('Ubuntu on Desk PC')
})

it('never reads a WSL host too old for relayed clients', () => {
  expect(loadableRelayedWslHostIds(views)).toEqual([views[0]!.environmentId])
})

it('shows a host its machine stopped idle as asleep, never as connected or disconnected', () => {
  const asleep = { ...view('Ubuntu'), idle: true as const }
  setRelayedWslHosts([asleep])
  const hostId = toRuntimeExecutionHostId(asleep.environmentId)
  const entry = (
    id: ExecutionHostRegistryEntry['id'],
    health: ExecutionHostRegistryEntry['health']
  ) => ({ id, kind: 'runtime', label: id, detail: '', health }) satisfies ExecutionHostRegistryEntry
  const hosts = new Map([
    [toRuntimeExecutionHostId('win'), entry(toRuntimeExecutionHostId('win'), 'available')],
    [hostId, entry(hostId, 'connecting')]
  ])
  annotateRelayedWslHosts(hosts)
  expect(hosts.get(hostId)?.health).toBe('suspended')
})

it('shows a host asleep as its machine lists it, unrelayable until woken, while the machine can wake it', () => {
  const asleep = { ...view('Ubuntu'), idle: true as const, relay: 'unavailable' as const }
  setRelayedWslHosts([asleep])
  const hostId = toRuntimeExecutionHostId(asleep.environmentId)
  const machineId = toRuntimeExecutionHostId('win')
  const annotated = (machineHealth: ExecutionHostRegistryEntry['health']) => {
    const hosts = new Map<ExecutionHostRegistryEntry['id'], ExecutionHostRegistryEntry>([
      [
        machineId,
        { id: machineId, kind: 'runtime', label: 'win', detail: '', health: machineHealth }
      ],
      [hostId, { id: hostId, kind: 'runtime', label: 'x', detail: '', health: 'connecting' }]
    ])
    annotateRelayedWslHosts(hosts)
    return hosts.get(hostId)?.health
  }
  expect(annotated('available')).toBe('suspended')
  // Its machine is away: nothing can wake it from here.
  expect(annotated('disconnected')).toBe('disconnected')
})

it('names a host its machine removed by distro and machine, and stops calling it connecting', () => {
  const hostId = toRuntimeExecutionHostId('relayed-wsl:win:wsl%3AUbuntu')
  const label = () => {
    const host = buildExecutionHostRegistry({
      repos: [{ executionHostId: hostId }],
      settings: null,
      runtimeEnvironments: [{ id: 'win', name: 'Desk PC' }]
    }).find((entry) => entry.id === hostId)
    return [host?.label, host?.health]
  }
  // Its machine hasn't answered a list yet: it may still come.
  expect(label()).toEqual(['Ubuntu on Desk PC', 'connecting'])
  setRelayedWslHosts([], ['win'])
  expect(label()).toEqual(['Ubuntu on Desk PC', 'disconnected'])
})
