import { refreshRelayedWslHosts } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog'
import { followableRelayedWslHostIds } from '../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { AppState, AppStoreSet } from '../types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { structuralValuesEqualIgnoringUndefined } from '../../../../shared/collections/structural-value-equality'
import { isRemovedRuntimeHostId } from './removed-runtime-host-rows'
import { getEnvironmentSshStateGeneration } from '../slices/ssh/runtime-environment-ssh'
import { getRuntimeTargetHostId } from '../../runtime/rpc/targets/runtime-client-target'
import {
  readSharedBotHosts,
  sharedBotHostsAnswered
} from '../../runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import type { HostIdentityFence } from '../../runtime/rpc/environment-revisions/host-identity-fence'
import {
  captureHostIdentityFence,
  isHostIdentityFenceCurrent
} from '../../runtime/rpc/environment-revisions/host-identity-fence'

export type HostCatalogKind = 'repos' | 'project-groups' | 'folder-workspaces'

export type HostCatalogIdentity = {
  target: RuntimeClientTarget
  identity: HostIdentityFence
  sshStateGeneration: number | null
}

/** Identity fence plus data generations: guards reads that apply a host's catalog snapshot. */
export type HostCatalogFence = HostCatalogIdentity & { key: string; generation: number }

type CatalogFenceStore = () => Pick<AppState, 'removedRuntimeEnvironmentIds'>

const latestHostCatalogGenerationByStore = new WeakMap<CatalogFenceStore, Map<string, number>>()

export function claimHostCatalogFence(
  get: CatalogFenceStore,
  kind: HostCatalogKind,
  target: RuntimeClientTarget
): HostCatalogFence {
  const key = `${kind}:${getRuntimeTargetHostId(target)}`
  let generations = latestHostCatalogGenerationByStore.get(get)
  if (!generations) {
    generations = new Map()
    latestHostCatalogGenerationByStore.set(get, generations)
  }
  const generation = (generations.get(key) ?? 0) + 1
  generations.set(key, generation)
  return {
    key,
    generation,
    target,
    identity: captureHostIdentityFence({ target, at: 'local' }),
    sshStateGeneration:
      target.kind === 'environment' ? getEnvironmentSshStateGeneration(target.environmentId) : null
  }
}

export function isHostCatalogFenceCurrent(
  get: CatalogFenceStore,
  fence: HostCatalogFence
): boolean {
  if (latestHostCatalogGenerationByStore.get(get)?.get(fence.key) !== fence.generation) {
    return false
  }
  return isHostCatalogIdentityCurrent(get(), fence)
}

export function isHostCatalogIdentityCurrent(
  state: Pick<AppState, 'removedRuntimeEnvironmentIds'>,
  fence: HostCatalogIdentity
): boolean {
  if (fence.target.kind !== 'environment') {
    return true
  }
  return (
    !isRemovedRuntimeHostId(
      getRuntimeTargetHostId(fence.target),
      state.removedRuntimeEnvironmentIds
    ) &&
    getEnvironmentSshStateGeneration(fence.target.environmentId) === fence.sshStateGeneration &&
    isHostIdentityFenceCurrent(fence.identity)
  )
}

// A newer request can fail. Follow-up reads belong to the last published catalog until replaced.
const publishedFences = new WeakMap<HostCatalogIdentity, HostCatalogFence>()

export function isPublishedRepoCatalogCurrent(
  state: Pick<AppState, 'repoCatalogByHost' | 'removedRuntimeEnvironmentIds'>,
  fence: HostCatalogFence
): boolean {
  const catalog = state.repoCatalogByHost[getRuntimeTargetHostId(fence.target)]
  return (
    !!catalog &&
    publishedFences.get(catalog) === fence &&
    isHostCatalogIdentityCurrent(state, fence)
  )
}

export function withHostCatalogIdentity(
  catalogs: Partial<Record<ExecutionHostId, HostCatalogIdentity>>,
  hostId: ExecutionHostId,
  fence: HostCatalogFence
): Partial<Record<ExecutionHostId, HostCatalogIdentity>> {
  const next: HostCatalogIdentity = {
    target: fence.target,
    identity: fence.identity,
    sshStateGeneration: fence.sshStateGeneration
  }
  const current = catalogs[hostId]
  const identity = current && structuralValuesEqualIgnoringUndefined(current, next) ? current : next
  publishedFences.set(identity, fence)
  return identity === current ? catalogs : { ...catalogs, [hostId]: identity }
}

// Revoke only the pending catalog's authority to clear shared filters.
// Browsing and icon loading continue to use the last published catalog.
export function markProjectCatalogPending(
  set: AppStoreSet,
  get: CatalogFenceStore,
  fence: HostCatalogFence,
  field: 'projectRepoCatalogByHost' | 'projectGroupCatalogByHost'
): void {
  if (fence.target.kind !== 'environment') {
    return
  }
  const id = getRuntimeTargetHostId(fence.target)
  set((s) => {
    if (!s[field]?.[id] || !isHostCatalogFenceCurrent(get, fence)) {
      return s
    }
    const next = { ...s[field] }
    delete next[id]
    return { [field]: next }
  })
}

export function withRepoCatalogIdentity(
  state: Pick<AppState, 'repoCatalogByHost' | 'projectRepoCatalogByHost'>,
  hostId: ExecutionHostId,
  fence: HostCatalogFence
) {
  const repoCatalogByHost = withHostCatalogIdentity(state.repoCatalogByHost, hostId, fence)
  return {
    repoCatalogByHost,
    ...(fence.target.kind === 'environment' && {
      projectRepoCatalogByHost: {
        ...state.projectRepoCatalogByHost,
        [hostId]: repoCatalogByHost[hostId]
      }
    })
  }
}

async function listRuntimeEnvironmentsForAllHostLoad(): Promise<{ id: string }[] | null> {
  try {
    return (await window.api.runtimeEnvironments.list()) ?? []
  } catch (err) {
    console.warn('Failed to list runtime environments for all-host load:', err)
    return null
  }
}

function sharedBotHostEnvironmentIds(): string[] {
  return readSharedBotHosts().map((host) => host.environmentId)
}

/** Claim each runtime fence before listing; stale loads claim none and callers own settlement. */
export async function loadRuntimeHostCatalogs(
  get: CatalogFenceStore,
  kind: HostCatalogKind,
  load: (
    target: Extract<RuntimeClientTarget, { kind: 'environment' }>,
    fence: HostCatalogFence
  ) => Promise<void>,
  isCurrentLoad: () => boolean = () => true,
  /** Called only when the environment list itself answered, so absence from it is authoritative. */
  onListed?: (environmentIds: readonly string[]) => void
): Promise<void> {
  // Relayed WSL hosts list on their own, so no other host's load waits on their machines.
  const relayedRefresh = refreshRelayedWslHosts()
  // A shared agent's host lists its agent's workspaces here (its repos load for worker pages and
  // stay out of Projects). Its shares are awaited, so a load at startup does not read them as gone.
  const [listed] = await Promise.all([
    listRuntimeEnvironmentsForAllHostLoad(),
    sharedBotHostsAnswered()
  ])
  if (!isCurrentLoad()) {
    return
  }
  const shared = sharedBotHostEnvironmentIds()
  const environmentIds = [
    ...new Set([...(listed ?? []).map((environment) => environment.id), ...shared])
  ]
  const loadHost = (environmentId: string): Promise<void> => {
    const target = { kind: 'environment' as const, environmentId }
    return load(target, claimHostCatalogFence(get, kind, target))
  }
  await Promise.all([
    ...environmentIds.map(loadHost),
    relayedRefresh.then(async (relayed) => {
      if (!isCurrentLoad()) {
        return
      }
      // A listed stopped host is never read; before its machine verifies, its restored owners still clear.
      // One its machine stopped idle keeps its last workspaces: this load is automatic, and only a
      // person's opening, Refresh or Wake may wake it.
      if (listed) {
        onListed?.([...environmentIds, ...relayed.map((host) => host.environmentId)])
      }
      await Promise.all(followableRelayedWslHostIds(relayed).map(loadHost))
    })
  ])
}
