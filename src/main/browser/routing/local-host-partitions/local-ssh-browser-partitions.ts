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
  session: Session
  proxyEndpoint: BrowserRouteProxyEndpoint
  appliedEndpoint?: BrowserRouteProxyEndpoint
  applying?: Promise<void>
}

type PendingLocalSshPartition = {
  targetId: string
  browserProfileId: string
  storage: { partition: string | null }
  promise: Promise<PreparedLocalSshPartition>
  confirm?: Promise<void>
}

const preparedByIdentityKey = new Map<string, PendingLocalSshPartition>()
const preparedByPartition = new Map<string, PreparedLocalSshPartition>()
const latestEndpointByTarget = new Map<string, BrowserRouteProxyEndpoint>()
const partitionBySession = new WeakMap<Session, string>()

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

// Verify the proxy before exposing the partition to the renderer.
export async function prepareLocalSshBrowserPartition(input: {
  signal?: AbortSignal
  targetId: string
  browserProfileId: string
  /** The error card's "Try anyway" bypasses the forwarding probe. */
  skipProbe?: boolean
}): Promise<{ partition: string }> {
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  // Keep skipped probes separate so "Check again" cannot reuse a bypassed success.
  const identityKey = JSON.stringify([
    input.targetId,
    input.browserProfileId,
    input.skipProbe === true
  ])
  let pending = preparedByIdentityKey.get(identityKey)
  const existing = pending !== undefined
  if (!pending) {
    const storage: PendingLocalSshPartition['storage'] = { partition: null }
    let created: PendingLocalSshPartition | undefined
    const promise = prepareFresh(
      input,
      storage,
      () => preparedByIdentityKey.get(identityKey) === created
    )
    created = {
      targetId: input.targetId,
      browserProfileId: input.browserProfileId,
      storage,
      promise
    }
    pending = created
    preparedByIdentityKey.set(identityKey, pending)
    promise.catch(() => {
      if (preparedByIdentityKey.get(identityKey) === pending) {
        preparedByIdentityKey.delete(identityKey)
      }
    })
  }
  const prepared = await pending.promise
  if (hasHostedSshBrowserRouteFactory() && existing) {
    const current = (pending.confirm ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        if (preparedByIdentityKey.get(identityKey) !== pending) {
          throw new Error('browser_local_route_target_invalid')
        }
        const endpoint = await retainLocalSshBrowserRoute(pending.targetId, undefined, input.signal)
        const live =
          preparedByIdentityKey.get(identityKey) === pending
            ? preparedByPartition.get(prepared.partition)
            : undefined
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
  if (preparedByIdentityKey.get(identityKey) !== pending) {
    throw new Error('browser_local_route_target_invalid')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  return { partition: prepared.partition }
}

async function applyCurrentProxy(state: PreparedLocalSshPartition): Promise<void> {
  while (
    !state.appliedEndpoint ||
    !sameBrowserRouteProxyEndpoint(state.appliedEndpoint, state.proxyEndpoint)
  ) {
    const target = state.proxyEndpoint
    if (!target.certificate) {
      throw new Error('browser_route_partition_proxy_retarget')
    }
    state.applying ??= setBrowserRouteProxy(state.session, target, 'own-computer')
      .then(async () => {
        await state.session.closeAllConnections()
        await verifyBrowserRouteProxy(
          state.session,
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
      .map((state) => ((state.proxyEndpoint = endpoint), applyCurrentProxy(state)))
  )
}

export async function restorePinnedLocalSshBrowserProxies(): Promise<void> {
  const seen = new Set<string>()
  const restore = async (state: PreparedLocalSshPartition): Promise<void> => {
    if (!state.proxyEndpoint.certificate || seen.has(state.partition)) {
      return
    }
    seen.add(state.partition)
    await state.session.resolveProxy('http://127.0.0.1/')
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
  input: { signal?: AbortSignal; targetId: string; browserProfileId: string; skipProbe?: boolean },
  storage: PendingLocalSshPartition['storage'],
  isCurrentPending: () => boolean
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
    proxyEndpoint = latestEndpointByTarget.get(input.targetId) ?? proxyEndpoint
  }
  const targetPartition = deriveLocalSshBrowserPartition(
    orcaProfileId,
    input.targetId,
    input.browserProfileId
  ).partition
  await waitForBrowserRoutePartitionRetirement(targetPartition)
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  if (!isCurrentPending()) {
    throw new Error('browser_local_route_target_invalid')
  }
  const derived = bindLocalSshBrowserPartitionFor(
    orcaProfileId,
    input.targetId,
    input.browserProfileId
  )
  storage.partition = derived.partition
  proxyEndpoint = latestEndpointByTarget.get(input.targetId) ?? proxyEndpoint
  const partitionSession = session.fromPartition(derived.partition)
  const hadLiveSibling = preparedByPartition.has(derived.partition)
  await prepareBrowserRouteSessionPolicy({
    partition: derived.partition,
    browserProfileId: input.browserProfileId,
    proxyEndpoint,
    isCurrent: () =>
      (latestEndpointByTarget.get(input.targetId) ?? proxyEndpoint) === proxyEndpoint,
    dependencies: {
      getSession: (partition) => session.fromPartition(partition),
      setupPolicies: ({ partition, browserProfileId }) =>
        browserSessionRegistry.setupRoutePartitionPolicies(partition, browserProfileId),
      clearPolicies: ({ partition }) => {
        if (!hadLiveSibling || !preparedByPartition.has(partition)) {
          browserSessionRegistry.clearRoutePartitionPolicies(partition)
        }
      }
    }
  })
  const prepared: PreparedLocalSshPartition = {
    partition: derived.partition,
    targetId: input.targetId,
    browserProfileId: input.browserProfileId,
    session: partitionSession,
    proxyEndpoint,
    appliedEndpoint: proxyEndpoint
  }
  if (!isCurrentPending()) {
    if (!preparedByPartition.has(derived.partition)) {
      browserSessionRegistry.clearRoutePartitionPolicies(derived.partition)
    }
    throw new Error('browser_local_route_target_invalid')
  }
  preparedByPartition.set(derived.partition, prepared)
  partitionBySession.set(partitionSession, derived.partition)
  const latest = latestEndpointByTarget.get(input.targetId)
  if (latest) {
    prepared.proxyEndpoint = latest
    await applyCurrentProxy(prepared)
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
      if (prepared && preparedByIdentityKey.get(identityKey) === pending) {
        preparedByIdentityKey.delete(identityKey)
        if (
          [...preparedByIdentityKey.values()].some(
            (other) => other.storage.partition === prepared.partition
          )
        ) {
          continue
        }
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
    // A failed target read must not strand cookies in the jars we already know.
    if (partitions.size > 0) {
      await releaseEvictedBrowserRoutePartitionStorage(
        [...partitions],
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
    // Every persisted target: listTargets() hides recipe-VM hosts whose jars still hold this profile's cookies.
    const targetIds = await browserSshTargetIds()
    const remaining = boundLocalSshBrowserPartitionsForProfile(targetIds, profileId).filter(
      (partition) => !partitions.has(partition)
    )
    if (remaining.length > 0) {
      await releaseEvictedBrowserRoutePartitionStorage(
        remaining,
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
  }
}
