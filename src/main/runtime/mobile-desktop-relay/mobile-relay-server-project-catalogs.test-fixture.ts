import { createProjectGroup } from '../../../shared/project/groups/project-groups'
import { RUNTIME_PROTOCOL_VERSION } from '../../../shared/remote-runtime/protocol/protocol-version'
import type { RuntimeEnvironmentStatus } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  MobileDesktopRelayHosts,
  MobileDesktopRelayListing
} from './mobile-desktop-relay-hosts'
import type { ProjectCatalogRelayHosts } from './mobile-relay-server-project-catalogs'

type WatchCallbacks = Parameters<MobileDesktopRelayHosts['watchChanges']>[2]
type StatusListener = Parameters<MobileDesktopRelayHosts['onStatusChanged']>[0]
type RetiredListener = Parameters<MobileDesktopRelayHosts['onEnvironmentRetired']>[0]

export const makeTestStatus = (runtimeId: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: health reads only the protocol fields.
  ({
    checkedAt: 1,
    status: {
      runtimeId,
      capabilities: ['mobile.delegatedDevices.v1'],
      runtimeProtocolVersion: RUNTIME_PROTOCOL_VERSION,
      minCompatibleRuntimeClientVersion: RUNTIME_PROTOCOL_VERSION
    }
  }) as unknown as RuntimeEnvironmentStatus

export const makeTestGroup = (id: string, name: string) => ({
  ...createProjectGroup({ name, createdFrom: 'manual', tabOrder: 0, now: 1 }),
  id
})

export const makeTestRepo = (id: string, projectGroupId: string) => ({
  id,
  path: `/srv/${id}`,
  displayName: id,
  badgeColor: '#fff',
  addedAt: 1,
  projectGroupId
})

export function createProjectCatalogTestHosts(serverIds: readonly string[]) {
  let listCalls = 0
  let rpcCalls = 0
  const serverGates = new Map<string, PromiseWithResolvers<void>>()
  const serverArrivals = new Map<string, () => void>()
  const failServers = new Set<string>()
  const failMethods = new Set<string>()
  const abortSignals: AbortSignal[] = []
  const serverRepos = new Map(
    serverIds.map((id, i) => [id, [makeTestRepo(`repo-${i + 1}`, `group-${i + 1}`)]])
  )
  const serverGroups = new Map(
    serverIds.map((id, i) => [id, [makeTestGroup(`group-${i + 1}`, `Group ${i + 1}`)]])
  )
  const pairingRevisions = new Map(serverIds.map((id) => [id, 1]))
  const statusListeners = new Set<StatusListener>()
  const retiredListeners = new Set<RetiredListener>()
  const catalogListeners = new Set<() => void>()
  const watches = new Map<
    string,
    { callbacks: WatchCallbacks; closed: boolean; current: boolean }
  >()

  const listing = (): MobileDesktopRelayListing => ({
    environments: serverIds.map((id) => ({
      id,
      name: id,
      pairingRevision: pairingRevisions.get(id) ?? 1,
      runtimeId: `rt-${id}`
    })),
    statusByEnvironmentId: new Map(serverIds.map((id) => [id, makeTestStatus(`rt-${id}`)])),
    sshTargetLabels: new Map(),
    sshConnectionStates: new Map()
  })

  const hosts: ProjectCatalogRelayHosts = {
    list: async () => {
      listCalls += 1
      return listing()
    },
    call: async (host, method, _params, options) => {
      rpcCalls += 1
      if (options?.signal) {
        abortSignals.push(options.signal)
      }
      if (method === 'repo.list') {
        serverArrivals.get(host.environmentId)?.()
      }
      const gate = serverGates.get(host.environmentId)
      if (gate) {
        await gate.promise
      }
      if (failServers.has(host.environmentId)) {
        throw new Error('pairing_fence_mismatch')
      }
      if (failMethods.has(`${host.environmentId}:${method}`)) {
        return {
          id: method,
          ok: false as const,
          _meta: { runtimeId: `rt-${host.environmentId}` },
          error: { code: 'timeout', message: 'timed out' }
        }
      }
      const result =
        method === 'repo.list'
          ? { repos: serverRepos.get(host.environmentId) ?? [] }
          : method === 'projectGroup.list'
            ? { groups: serverGroups.get(host.environmentId) ?? [] }
            : { projects: [], setups: [] }
      return {
        id: method,
        ok: true as const,
        _meta: { runtimeId: `rt-${host.environmentId}` },
        result
      }
    },
    onStatusChanged: (listener) => {
      statusListeners.add(listener)
      return () => statusListeners.delete(listener)
    },
    onEnvironmentRetired: (listener) => {
      retiredListeners.add(listener)
      return () => retiredListeners.delete(listener)
    },
    onCatalogChanged: (listener) => {
      catalogListeners.add(listener)
      return () => catalogListeners.delete(listener)
    },
    watchChanges: (host, _expected, callbacks) => {
      const entry = { callbacks, closed: false, current: true }
      watches.set(host.environmentId, entry)
      return {
        close: () => {
          entry.closed = true
          entry.current = false
        },
        current: () => entry.current && !entry.closed
      }
    }
  }

  return {
    hosts,
    serverGates,
    serverArrivals,
    failServers,
    failMethods,
    abortSignals,
    serverRepos,
    serverGroups,
    pairingRevisions,
    watches,
    emitStatus: (contact?: { environmentId: string; inContact: boolean }) =>
      statusListeners.forEach((fn) => fn(contact)),
    emitRetired: (environmentId: string) => retiredListeners.forEach((fn) => fn(environmentId)),
    emitCatalogChanged: () => catalogListeners.forEach((fn) => fn()),
    counts: () => ({ listCalls, rpcCalls })
  }
}
