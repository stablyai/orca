import { withTimeout } from '../../cdp/commands/cdp-command-timeout'
import { app, session, webContents, type Session, type WebContents } from 'electron'
import { withTimeoutResult } from '../../../../shared/concurrency/promise-timeout-fallback'
import { closeRouteGuest } from '../guest-authority/browser-route-guest-guard'
import { activeBrowserRoutePartitionOrcaProfileId } from '../partitions/browser-route-partition-binding-runtime'
import {
  isBrowserRoutePartitionRetainedByAnyOwner,
  registerBrowserRoutePartitionRetentionProbe
} from '../partitions/browser-route-partition-retention'
import { waitForBrowserRoutePartitionRetirement } from '../partitions/browser-route-partition-retirement-gate'
import { releaseEvictedBrowserRoutePartitionStorage } from '../partitions/browser-route-partition-storage-dependencies'
import { prepareBrowserRouteSessionPolicy } from '../sessions/browser-route-session-policy'
import {
  bumpCookieTargetEpoch,
  sshHostCookieTargetKey
} from '../../cookies/refresh/browser-cookie-import-record'
import { enforceBrowserRouteWebRtcPolicy } from '../../network/egress/browser-route-webrtc-policy'
import { browserSessionRegistry } from '../../sessions/profiles/browser-session-registry'
import {
  bindLocalSshBrowserPartitionFor,
  boundLocalSshBrowserPartitionsForProfile,
  deriveLocalSshBrowserPartition
} from './local-ssh-browser-partition-bindings'
import { getSshTargetRegistryStore } from '../../../ssh/targets/ssh-target-registry'
import {
  closeLocalSshBrowserRouteForTarget,
  probeLocalSshBrowserRouteForwarding,
  retainLocalSshBrowserRoute
} from './local-ssh-browser-route'

type PreparedLocalSshPartition = {
  partition: string
  targetId: string
  browserProfileId: string
}

type PendingLocalSshState = {
  cancelled: boolean
  partition: string | null
}

type PendingLocalSshPartition = {
  targetId: string
  browserProfileId: string
  state: PendingLocalSshState
  promise: Promise<PreparedLocalSshPartition>
}

const SSH_PREPARE_BOUND_MS = 20_000
const RELEASE_PENDING_PREPARE_BOUND_MS = 1_000

const preparedByIdentityKey = new Map<string, PendingLocalSshPartition>()
const preparedByPartition = new Map<string, PreparedLocalSshPartition>()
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
  if (!pending) {
    const state: PendingLocalSshState = { cancelled: false, partition: null }
    const promise = withTimeout(
      prepareFresh(input, state),
      SSH_PREPARE_BOUND_MS,
      'browser_session_proxy_timeout'
    )
    pending = { ...input, state, promise }
    preparedByIdentityKey.set(identityKey, pending)
    promise.catch(() => {
      state.cancelled = true
      if (preparedByIdentityKey.get(identityKey) === pending) {
        preparedByIdentityKey.delete(identityKey)
      }
    })
  }
  const prepared = await pending.promise
  if (pending.state.cancelled) {
    throw new Error('browser_local_route_cancelled')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  return { partition: prepared.partition }
}

async function prepareFresh(
  input: { targetId: string; browserProfileId: string; skipProbe?: boolean },
  state: PendingLocalSshState
): Promise<PreparedLocalSshPartition> {
  const assertNotCancelled = (): void => {
    if (state.cancelled) {
      throw new Error('browser_local_route_cancelled')
    }
  }
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    throw new Error('browser_local_route_profile_unavailable')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  const proxyEndpoint = await retainLocalSshBrowserRoute(input.targetId)
  assertNotCancelled()
  if (!input.skipProbe) {
    // Explain disabled TCP forwarding before pages fail with opaque SOCKS errors.
    const verdict = await probeLocalSshBrowserRouteForwarding(input.targetId)
    assertNotCancelled()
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
  assertNotCancelled()
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  const derived = bindLocalSshBrowserPartitionFor(
    orcaProfileId,
    input.targetId,
    input.browserProfileId
  )
  state.partition = derived.partition
  await prepareBrowserRouteSessionPolicy({
    partition: derived.partition,
    browserProfileId: input.browserProfileId,
    proxyEndpoint,
    isCancelled: () => state.cancelled,
    dependencies: {
      getSession: (partition) => session.fromPartition(partition),
      setupPolicies: ({ partition, browserProfileId }) =>
        browserSessionRegistry.setupRoutePartitionPolicies(partition, browserProfileId),
      clearPolicies: ({ partition }) =>
        browserSessionRegistry.clearRoutePartitionPolicies(partition)
    }
  })
  if (state.cancelled) {
    cleanupPreparedLocalSshPartition(derived.partition)
    throw new Error('browser_local_route_cancelled')
  }
  const prepared: PreparedLocalSshPartition = {
    partition: derived.partition,
    targetId: input.targetId,
    browserProfileId: input.browserProfileId
  }
  preparedByPartition.set(derived.partition, prepared)
  partitionBySession.set(session.fromPartition(derived.partition), derived.partition)
  ensureLocalSshWebRtcGuard()
  return prepared
}

const isPartitionOwned = (partition: string): boolean =>
  [...preparedByIdentityKey.values()].some((pending) => pending.state.partition === partition)

function cleanupPreparedLocalSshPartition(partition: string): void {
  if (isPartitionOwned(partition)) {
    return
  }
  preparedByPartition.delete(partition)
  const partitionSession = session.fromPartition(partition)
  partitionBySession.delete(partitionSession)
  for (const contents of webContents.getAllWebContents()) {
    if (!contents.isDestroyed() && contents.session === partitionSession) {
      closeRouteGuest(contents)
    }
  }
  try {
    browserSessionRegistry.clearRoutePartitionPolicies(partition)
  } catch {}
}

export function enforceLocalSshWebRtcPolicyForGuest(guest: WebContents): void {
  if (localSshBrowserPartitionForSession(guest.session)) {
    enforceBrowserRouteWebRtcPolicy(guest, () => {})
  }
}

let webRtcGuardInstalled = false
function ensureLocalSshWebRtcGuard(): void {
  if (webRtcGuardInstalled) {
    return
  }
  webRtcGuardInstalled = true
  // Cover guests created outside the explicit route-attachment paths.
  app.on('web-contents-created', (_event, contents) =>
    enforceLocalSshWebRtcPolicyForGuest(contents)
  )
}

/** Stops guests and releases route records; the caller clears storage afterward. */
export async function releaseLocalSshBrowserPartitionsForTarget(targetId: string): Promise<void> {
  bumpCookieTargetEpoch(sshHostCookieTargetKey(targetId))
  try {
    await closeLocalSshBrowserRouteForTarget(targetId)
  } finally {
    await releasePreparedPartitions((pending) => pending.targetId === targetId)
  }
}

function scheduleLatePreparedCleanup(pending: PendingLocalSshPartition): void {
  const finish = (partition: string | null): void => {
    if (!partition) {
      return
    }
    cleanupPreparedLocalSshPartition(partition)
    void releaseEvictedBrowserRoutePartitionStorage(
      [partition],
      isBrowserRoutePartitionRetainedByAnyOwner
    )
  }
  void pending.promise.then(
    (late) => finish(late.partition),
    () => finish(pending.state.partition)
  )
}

async function releasePreparedPartitions(
  owns: (pending: PendingLocalSshPartition) => boolean,
  released = new Set<string>()
): Promise<void> {
  let failure: unknown
  const matching: PendingLocalSshPartition[] = []
  for (const [identityKey, pending] of preparedByIdentityKey) {
    if (owns(pending)) {
      pending.state.cancelled = true
      preparedByIdentityKey.delete(identityKey)
      matching.push(pending)
    }
  }
  for (const pending of matching) {
    const outcome = await withTimeoutResult(
      pending.promise.catch(() => null),
      RELEASE_PENDING_PREPARE_BOUND_MS
    )
    const partition = pending.state.partition
    if (!outcome.ok) {
      scheduleLatePreparedCleanup(pending)
    }
    if (partition) {
      released.add(partition)
      try {
        cleanupPreparedLocalSshPartition(partition)
      } catch (error) {
        failure ??= error
      }
    }
  }
  if (failure) {
    throw failure
  }
}

registerBrowserRoutePartitionRetentionProbe(isPartitionOwned)

// Registry stays routing-agnostic; this module installs its own profile-deletion hook.
browserSessionRegistry.onProfileDeleted = async (profileId) => {
  const partitions = new Set<string>()
  try {
    await releasePreparedPartitions((pending) => pending.browserProfileId === profileId, partitions)
  } finally {
    // A jar an earlier launch or a Settings import bound has no prepared record; find it by host.
    // Runs even when a prepared jar failed to release, so the profile's other jars still go.
    const targetIds = (getSshTargetRegistryStore()?.listTargets() ?? []).map((target) => target.id)
    for (const bound of boundLocalSshBrowserPartitionsForProfile(targetIds, profileId)) {
      partitions.add(bound)
    }
    if (partitions.size) {
      const { retireBrowserRoutePartitions } =
        await import('../partitions/browser-route-partition-storage-runtime')
      await retireBrowserRoutePartitions([...partitions], 'ssh profile removal')
    }
  }
}
