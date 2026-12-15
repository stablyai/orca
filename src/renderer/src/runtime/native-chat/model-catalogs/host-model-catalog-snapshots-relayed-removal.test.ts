// A paired machine's own WSL host goes with the machine: once it is removed, its model lists stop
// reloading on contact and are forgotten, so a host paired again later starts clean.
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { connectedRuntimeStatus } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

const watched = vi.hoisted((): { stops: Map<string, () => void>; forgotten: unknown[] } => ({
  stops: new Map(),
  forgotten: []
}))

vi.mock('./host-model-catalog-snapshots', () => ({
  forgetHostModelCatalogSnapshots: (target: unknown) => watched.forgotten.push(target),
  hostModelCatalogSnapshotAgents: () => [],
  preloadHostModelCatalogSnapshots: async () => {}
}))
vi.mock('../agent-catalogs/host-structured-agents', () => ({
  readHostStructuredAgentsForRuntime: () => null,
  subscribeHostStructuredAgents: () => () => {}
}))
vi.mock('../../hosts/capabilities/local-runtime-capabilities', () => ({
  ensureLocalRuntimeCapabilities: async () => null,
  readLocalRuntimeCapabilitiesOrUnknown: () => null,
  subscribeLocalRuntimeCapabilitiesKnown: () => () => {}
}))
vi.mock('../local-sessions/local-structured-chats', () => ({
  localStructuredChatsInUse: async () => false
}))
vi.mock('../../hosts/connections/runtime-host-contact-regained', () => ({
  subscribeRuntimeHostContactRegained: (environmentId: string) => {
    const stop = vi.fn()
    watched.stops.set(environmentId, stop)
    return stop
  }
}))

const { installHostModelCatalogSnapshotsSync } = await import('./host-model-catalog-snapshots-sync')

const RELAYED = 'relayed-wsl:desk-pc:wsl%3AUbuntu'

afterEach(() => {
  watched.stops.clear()
  watched.forgotten.length = 0
})

it('stops watching a relayed host and forgets its lists once its machine is removed', () => {
  useAppStore.setState({ removedRuntimeEnvironmentIds: new Set() })
  useAppStore.getState().setRuntimeEnvironmentStatus(RELAYED, connectedRuntimeStatus('wsl', 0))
  const uninstall = installHostModelCatalogSnapshotsSync()
  const stop = watched.stops.get(RELAYED)
  expect(stop).toBeDefined()

  useAppStore.setState({ removedRuntimeEnvironmentIds: new Set(['desk-pc']) })

  expect(stop).toHaveBeenCalledTimes(1)
  expect(watched.forgotten).toContainEqual({ kind: 'environment', environmentId: RELAYED })
  uninstall()
})

it('never starts watching a relayed host whose machine was removed', () => {
  useAppStore.setState({ removedRuntimeEnvironmentIds: new Set(['desk-pc']) })
  useAppStore.getState().setRuntimeEnvironmentStatus(RELAYED, connectedRuntimeStatus('wsl', 0))
  const uninstall = installHostModelCatalogSnapshotsSync()
  expect(watched.stops.has(RELAYED)).toBe(false)
  uninstall()
})
