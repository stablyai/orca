import { app, session, webContents, type Session, type WebContents } from 'electron'
import { closeRouteGuest } from '../guest-authority/browser-route-guest-guard'
import { activeBrowserRoutePartitionOrcaProfileId } from '../partitions/browser-route-partition-binding-runtime'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  registerBrowserRoutePartitionRetentionProbe
} from '../partitions/browser-route-partition-retention'
import {
  waitForBrowserRoutePartitionRetirement,
  whenBrowserRoutePartitionsReady
} from '../partitions/browser-route-partition-retirement-gate'
import { releaseEvictedBrowserRoutePartitionStorage } from '../partitions/browser-route-partition-storage-dependencies'
import {
  prepareBrowserRouteSessionPolicy,
  sameBrowserRouteProxyEndpoint,
  setBrowserRouteProxy,
  verifyBrowserRouteProxy,
  type BrowserRouteProxyEndpoint
} from '../sessions/browser-route-session-policy'
import { registerPinnedProxyRestorer } from '../sessions/browser-route-session-runtime'
import { enforceBrowserRouteWebRtcPolicy } from '../../network/egress/browser-route-webrtc-policy'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  bindLocalSshBrowserPartitionFor,
  boundLocalSshBrowserPartitionsForProfile,
  deriveLocalSshBrowserPartition
} from './local-ssh-browser-partition-bindings'
import { persistedStore } from '../../../ssh/application/ssh-application-context'
import { browserSshTargetIds } from './local-ssh-browser-targets'
import {
  closeLocalSshBrowserRouteForTarget,
  hasHostedSshBrowserRouteFactory,
  probeLocalSshBrowserRouteForwarding,
  retainLocalSshBrowserRoute,
  setLocalSshBrowserRouteRuntime
} from './local-ssh-browser-route'

type PreparedLocalSshPartition = {
  partition: string
  targetId: string
  browserProfileId: string
  proxyEndpoint: BrowserRouteProxyEndpoint
  appliedEndpoint?: BrowserRouteProxyEndpoint
  applying?: Promise<void>
  failed?: boolean
  generation?: number
}

type PendingLocalSshPartition = {
  targetId: string
  browserProfileId: string
  signal?: AbortSignal
  storage: { partition: string | null }
  promise: Promise<PreparedLocalSshPartition>
  confirm?: Promise<void>
}

const preparedByIdentityKey = new Map<string, PendingLocalSshPartition>()
const preparedByPartition = new Map<string, PreparedLocalSshPartition>()
const latestEndpointByTarget = new Map<string, BrowserRouteProxyEndpoint>()
const partitionBySession = new WeakMap<Session, string>()
const targetRemovalCount = new Map<string, number>()

export function localSshBrowserTargetRemovalCount(targetId: string): number {
  return targetRemovalCount.get(targetId) ?? 0
}

export function isLocalSshBrowserPartition(partition: string): boolean {
  const prepared = preparedByPartition.get(partition)
  if (!prepared) {
    return false
  }
  try {
    browserSessionRegistry.requireRouteBrowserProfile(prepared.browserProfileId)
    return true
  } catch {
    return false
  }
}

/** The jar this target's routed pages of this profile use; null until a page has prepared it. */
export function preparedLocalSshBrowserPartition(
  targetId: string,
  browserProfileId: string
): string | null {
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    return null
  }
  const { partition } = deriveLocalSshBrowserPartition(orcaProfileId, targetId, browserProfileId)
  return isLocalSshBrowserPartition(partition) ? partition : null
}

export function localSshBrowserPartitionForSession(webSession: Session): string | null {
  return partitionBySession.get(webSession) ?? null
}

export function localSshBrowserTargetIdForSession(webSession: Session): string | null {
  const partition = partitionBySession.get(webSession)
  return partition ? (preparedByPartition.get(partition)?.targetId ?? null) : null
}

export function localSshBrowserProfileIdForSession(webSession: Session): string | null {
  const partition = partitionBySession.get(webSession)
  const profileId = partition ? preparedByPartition.get(partition)?.browserProfileId : null
  return profileId && browserSessionRegistry.getProfile(profileId) ? profileId : null
}

type LocalSshPartitionIdentity = {
  targetId: string
  browserProfileId: string
  /** The error card's "Try anyway" bypasses the forwarding probe. */
  skipProbe?: boolean
}

function partitionIdentityKey(input: LocalSshPartitionIdentity): string {
  return JSON.stringify([input.targetId, input.browserProfileId, input.skipProbe === true])
}

export function preparedLocalSshPartitionGeneration(
  input: LocalSshPartitionIdentity
): { generation?: number } | null {
  const partition = preparedByIdentityKey.get(partitionIdentityKey(input))?.storage.partition
  if (!partition || !isLocalSshBrowserPartition(partition)) {
    return null
  }
  return { generation: preparedByPartition.get(partition)?.generation }
}

// Verify the proxy before exposing the partition to the renderer.
export async function prepareLocalSshBrowserPartition(
  input: LocalSshPartitionIdentity & { signal?: AbortSignal; targetGeneration?: number },
  retrySharedTimeout = true
): Promise<{ partition: string }> {
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  // Keep skipped probes separate so "Check again" cannot reuse a bypassed success.
  const identityKey = partitionIdentityKey(input)
  let pending = preparedByIdentityKey.get(identityKey)
  const existing = pending !== undefined
  if (!pending) {
    const storage: PendingLocalSshPartition['storage'] = { partition: null }
    const promise = prepareFresh(input, storage)
    pending = {
      targetId: input.targetId,
      browserProfileId: input.browserProfileId,
      signal: input.signal,
      storage,
      promise
    }
    preparedByIdentityKey.set(identityKey, pending)
    promise.catch(() => {
      if (preparedByIdentityKey.get(identityKey) === pending) {
        preparedByIdentityKey.delete(identityKey)
      }
    })
  }
  let prepared: PreparedLocalSshPartition
  try {
    prepared = await pending.promise
  } catch (error) {
    // A later pane can still have time left when the first pane's deadline expires.
    const timedOut =
      pending.signal?.aborted &&
      (error === pending.signal.reason ||
        (error instanceof Error && error.message === 'browser_local_route_ssh_unavailable'))
    if (
      existing &&
      retrySharedTimeout &&
      timedOut &&
      !input.signal?.aborted &&
      hasHostedSshBrowserRouteFactory()
    ) {
      return prepareLocalSshBrowserPartition(input, false)
    }
    throw error
  }
  if (hasHostedSshBrowserRouteFactory()) {
    if (existing) {
      await confirmHostedPartition(identityKey, pending, prepared, input.signal)
    }
    if (preparedByIdentityKey.get(identityKey) !== pending) {
      throw new Error('browser_local_route_target_invalid')
    }
    const live = preparedByPartition.get(prepared.partition)
    if (live && input.targetGeneration !== undefined) {
      live.generation = input.targetGeneration
    }
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  return { partition: prepared.partition }
}

async function confirmHostedPartition(
  identityKey: string,
  pending: PendingLocalSshPartition,
  prepared: PreparedLocalSshPartition,
  signal?: AbortSignal
): Promise<void> {
  const current = (pending.confirm ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const liveNow = () =>
        preparedByIdentityKey.get(identityKey) === pending
          ? preparedByPartition.get(prepared.partition)
          : undefined
      if (!liveNow()) {
        throw new Error('browser_local_route_target_invalid')
      }
      let endpoint: BrowserRouteProxyEndpoint
      try {
        endpoint = await retainLocalSshBrowserRoute(pending.targetId, undefined, signal)
      } catch (error) {
        if (
          (error instanceof Error && error.message === 'browser_local_route_target_invalid') ||
          !liveNow()
        ) {
          throw new Error('browser_local_route_target_invalid')
        }
        return
      }
      const live = liveNow()
      if (!live) {
        throw new Error('browser_local_route_target_invalid')
      }
      live.proxyEndpoint = latestEndpointByTarget.get(pending.targetId) ?? endpoint
      await applyCurrentProxy(live)
    })
  pending.confirm = current
  try {
    await current
  } finally {
    if (pending.confirm === current) {
      pending.confirm = undefined
    }
  }
}

async function applyCurrentProxy(state: PreparedLocalSshPartition): Promise<void> {
  const partitionSession = session.fromPartition(state.partition)
  while (
    !state.appliedEndpoint ||
    !sameBrowserRouteProxyEndpoint(state.appliedEndpoint, state.proxyEndpoint)
  ) {
    const target = state.proxyEndpoint
    if (!target.certificate) {
      throw new Error('browser_route_partition_proxy_retarget')
    }
    state.applying ??= setBrowserRouteProxy(partitionSession, target, 'own-computer')
      .then(async () => {
        await partitionSession.closeAllConnections()
        await verifyBrowserRouteProxy(
          partitionSession,
          target,
          'own-computer',
          () => state.proxyEndpoint === target
        )
        if (state.proxyEndpoint === target) {
          state.appliedEndpoint = target
        }
      })
      .catch((error: unknown) => {
        if (state.proxyEndpoint === target) {
          throw error
        }
      })
      .finally(() => {
        state.applying = undefined
      })
    await state.applying
    if (preparedByPartition.get(state.partition) !== state) {
      return
    }
  }
}

async function applyLocalSshBrowserProxy(
  targetId: string,
  endpoint: BrowserRouteProxyEndpoint
): Promise<void> {
  latestEndpointByTarget.set(targetId, endpoint)
  await Promise.all(
    [...preparedByPartition.values()]
      .filter((state) => state.targetId === targetId)
      .map((state) => {
        state.proxyEndpoint = endpoint
        return applyCurrentProxy(state)
      })
  )
}

export async function restorePinnedLocalSshBrowserProxies(): Promise<void> {
  const seen = new Set<PreparedLocalSshPartition>()
  const restore = async (state: PreparedLocalSshPartition): Promise<void> => {
    if (!state.proxyEndpoint.certificate || seen.has(state)) {
      return
    }
    seen.add(state)
    await session.fromPartition(state.partition).resolveProxy('http://127.0.0.1/')
    await state.applying?.catch(() => {})
    if (preparedByPartition.get(state.partition) !== state) {
      return
    }
    state.proxyEndpoint = latestEndpointByTarget.get(state.targetId) ?? state.proxyEndpoint
    state.appliedEndpoint = undefined
    await applyCurrentProxy(state)
  }
  await Promise.all([
    ...[...preparedByPartition.values()].map(restore),
    ...[...preparedByIdentityKey.values()].map((pending) =>
      pending.promise
        .then((p) => {
          const live = preparedByPartition.get(p.partition)
          return live ? restore(live) : undefined
        })
        .catch(() => {})
    )
  ])
}

setLocalSshBrowserRouteRuntime({
  onEndpoint: applyLocalSshBrowserProxy,
  hasLivePartitions: (targetId) =>
    [...preparedByPartition.values()].some((state) => state.targetId === targetId)
})
registerPinnedProxyRestorer(restorePinnedLocalSshBrowserProxies)

async function prepareFresh(
  input: LocalSshPartitionIdentity & { signal?: AbortSignal; targetGeneration?: number },
  storage: PendingLocalSshPartition['storage']
): Promise<PreparedLocalSshPartition> {
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    throw new Error('browser_local_route_profile_unavailable')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  let proxyEndpoint = await retainLocalSshBrowserRoute(input.targetId, undefined, input.signal)
  if (!input.skipProbe) {
    // Explain disabled TCP forwarding before pages fail with opaque SOCKS errors.
    const verdict = await probeLocalSshBrowserRouteForwarding(input.targetId, input.signal)
    if (verdict === 'forwarding-blocked') {
      throw new Error('browser_local_route_forwarding_blocked')
    }
    if (verdict === 'ssh-unavailable') {
      throw new Error('browser_local_route_ssh_unavailable')
    }
  }
  const targetPartition = deriveLocalSshBrowserPartition(
    orcaProfileId,
    input.targetId,
    input.browserProfileId
  ).partition
  await waitForBrowserRoutePartitionRetirement(targetPartition)
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  const derived = bindLocalSshBrowserPartitionFor(
    orcaProfileId,
    input.targetId,
    input.browserProfileId
  )
  storage.partition = derived.partition
  proxyEndpoint = latestEndpointByTarget.get(input.targetId) ?? proxyEndpoint
  const hosted = hasHostedSshBrowserRouteFactory()
  await prepareBrowserRouteSessionPolicy({
    partition: derived.partition,
    browserProfileId: input.browserProfileId,
    proxyEndpoint,
    ...(hosted
      ? {
          isCurrent: () =>
            (latestEndpointByTarget.get(input.targetId) ?? proxyEndpoint) === proxyEndpoint
        }
      : {}),
    dependencies: {
      getSession: (partition) => session.fromPartition(partition),
      setupPolicies: ({ partition, browserProfileId }) =>
        browserSessionRegistry.setupRoutePartitionPolicies(partition, browserProfileId),
      clearPolicies: ({ partition }) => {
        browserSessionRegistry.clearRoutePartitionPolicies(partition)
      }
    }
  })
  const prepared: PreparedLocalSshPartition = {
    partition: derived.partition,
    targetId: input.targetId,
    browserProfileId: input.browserProfileId,
    proxyEndpoint,
    generation: input.targetGeneration
  }
  const sibling = preparedByPartition.get(derived.partition)
  preparedByPartition.set(derived.partition, prepared)
  partitionBySession.set(session.fromPartition(derived.partition), derived.partition)
  if (hosted) {
    prepared.appliedEndpoint = proxyEndpoint
    const latest = latestEndpointByTarget.get(input.targetId)
    if (latest) {
      prepared.proxyEndpoint = latest
      try {
        await applyCurrentProxy(prepared)
      } catch (error) {
        prepared.failed = true
        // Release walks identity entries, so a record left behind here would keep its cookies for good.
        if (preparedByPartition.get(derived.partition) === prepared) {
          preparedByPartition.delete(derived.partition)
          if (sibling && !sibling.failed) {
            sibling.appliedEndpoint = undefined
            preparedByPartition.set(derived.partition, sibling)
          }
        }
        throw error
      }
    }
  }
  ensureLocalSshWebRtcGuard()
  return prepared
}

export function enforceLocalSshWebRtcPolicyForGuest(guest: WebContents): void {
  if (!localSshBrowserPartitionForSession(guest.session)) {
    return
  }
  enforceBrowserRouteWebRtcPolicy(guest, () => {})
}

let webRtcGuardInstalled = false
function ensureLocalSshWebRtcGuard(): void {
  if (webRtcGuardInstalled) {
    return
  }
  webRtcGuardInstalled = true
  // Cover guests created outside the explicit route-attachment paths.
  app.on('web-contents-created', (_event, contents) => {
    enforceLocalSshWebRtcPolicyForGuest(contents)
  })
}

/** Stops guests and releases route records; the caller clears storage afterward. */
export async function releaseLocalSshBrowserPartitionsForTarget(targetId: string): Promise<void> {
  targetRemovalCount.set(targetId, (targetRemovalCount.get(targetId) ?? 0) + 1)
  latestEndpointByTarget.delete(targetId)
  await closeLocalSshBrowserRouteForTarget(targetId)
  await releasePreparedPartitions((pending) => pending.targetId === targetId)
}

async function releasePreparedPartitions(
  owns: (pending: PendingLocalSshPartition) => boolean,
  released = new Set<string>()
): Promise<void> {
  let failure: unknown
  let contentsBySession: Map<Session, WebContents[]> | null = null
  const invalidateContents = (): void => {
    contentsBySession = null
  }
  app.on('web-contents-created', invalidateContents)
  try {
    for (const [identityKey, pending] of preparedByIdentityKey) {
      if (!owns(pending)) {
        continue
      }
      const prepared = await pending.promise.catch(() => null)
      if (pending.storage.partition) {
        released.add(pending.storage.partition)
      }
      if (prepared) {
        preparedByIdentityKey.delete(identityKey)
        preparedByPartition.delete(prepared.partition)
        // Close guests before clearing storage so they cannot recreate cookies after bindings are removed.
        const partitionSession = session.fromPartition(prepared.partition)
        if (!contentsBySession) {
          contentsBySession = new Map()
          for (const contents of webContents.getAllWebContents()) {
            if (!contents.isDestroyed()) {
              const peers = contentsBySession.get(contents.session) ?? []
              peers.push(contents)
              contentsBySession.set(contents.session, peers)
            }
          }
        }
        for (const contents of contentsBySession.get(partitionSession) ?? []) {
          if (!contents.isDestroyed()) {
            closeRouteGuest(contents)
          }
        }
        try {
          browserSessionRegistry.clearRoutePartitionPolicies(prepared.partition)
        } catch (error) {
          failure ??= error
        }
      }
    }
  } finally {
    app.removeListener('web-contents-created', invalidateContents)
  }
  if (failure) {
    throw failure
  }
}

registerBrowserRoutePartitionRetentionProbe(
  (partition) =>
    preparedByPartition.has(partition) ||
    [...preparedByIdentityKey.values()].some((pending) => pending.storage.partition === partition)
)

// Registry stays routing-agnostic; this module installs its own profile-deletion hook.
browserSessionRegistry.onProfileDeleted = async (profileId) => {
  await whenBrowserRoutePartitionsReady()
  const partitions = new Set<string>()
  try {
    await releasePreparedPartitions((pending) => pending.browserProfileId === profileId, partitions)
  } finally {
    // A jar an earlier launch or a Settings import bound has no prepared record; find it by host.
    // Runs even when a prepared jar failed to release, so the profile's other jars still go.
    // Every persisted target: listTargets() hides recipe-VM hosts whose jars still hold this profile's cookies.
    const targetIds = hasHostedSshBrowserRouteFactory()
      ? await browserSshTargetIds(undefined, true)
      : (persistedStore?.getSshTargets() ?? []).map((target) => target.id)
    for (const bound of boundLocalSshBrowserPartitionsForProfile(targetIds, profileId)) {
      partitions.add(bound)
    }
    await releaseEvictedBrowserRoutePartitionStorage(
      [...partitions],
      isBrowserRoutePartitionRetainedByAnyOwner
    )
  }
}
