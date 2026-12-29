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
  type BrowserRouteProxyEndpoint
} from '../sessions/browser-route-session-policy'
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
  probeLocalSshBrowserRouteForwarding,
  resumeLocalSshBrowserRoute,
  retainLocalSshBrowserRoute
} from './local-ssh-browser-route'

type PreparedLocalSshPartition = {
  partition: string
  targetId: string
  browserProfileId: string
  proxyEndpoint: BrowserRouteProxyEndpoint
}

type PendingLocalSshPartition = {
  targetId: string
  browserProfileId: string
  storage: { partition: string | null }
  promise: Promise<PreparedLocalSshPartition>
}

const preparedByIdentityKey = new Map<string, PendingLocalSshPartition>()
const preparedByPartition = new Map<string, PreparedLocalSshPartition>()
// Checked and skipped probes have separate records but share one Electron session.
const bindings = new Map<string, { records: number; release: () => void }>()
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
  if (!pending) {
    const storage: PendingLocalSshPartition['storage'] = { partition: null }
    const promise = prepareFresh(input, storage)
    pending = {
      targetId: input.targetId,
      browserProfileId: input.browserProfileId,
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
  const prepared = await pending.promise
  await resumeLocalSshBrowserRoute(input.targetId, input.signal)
  if (preparedByIdentityKey.get(identityKey) !== pending) {
    throw new Error('browser_local_route_target_invalid')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  return { partition: prepared.partition }
}

async function prepareFresh(
  input: { targetId: string; browserProfileId: string; skipProbe?: boolean },
  storage: PendingLocalSshPartition['storage']
): Promise<PreparedLocalSshPartition> {
  const orcaProfileId = activeBrowserRoutePartitionOrcaProfileId()
  if (!orcaProfileId) {
    throw new Error('browser_local_route_profile_unavailable')
  }
  browserSessionRegistry.requireRouteBrowserProfile(input.browserProfileId)
  const proxyEndpoint = await retainLocalSshBrowserRoute(input.targetId)
  if (!input.skipProbe) {
    // Explain disabled TCP forwarding before pages fail with opaque SOCKS errors.
    const verdict = await probeLocalSshBrowserRouteForwarding(input.targetId)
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
  let bound = false
  await prepareBrowserRouteSessionPolicy({
    partition: derived.partition,
    browserProfileId: input.browserProfileId,
    proxyEndpoint,
    dependencies: {
      getSession: (partition) => session.fromPartition(partition),
      setupPolicies: ({ partition, browserProfileId, bindSession }) => {
        if (bindSession) {
          const release = bindSession(session.fromPartition(partition))
          bindings.set(partition, { records: (bindings.get(partition)?.records ?? 0) + 1, release })
          bound = true
        }
        return browserSessionRegistry.setupRoutePartitionPolicies(partition, browserProfileId)
      },
      clearPolicies: ({ partition }) => {
        if (bound || !bindings.has(partition)) {
          clearPartitionPolicies(partition)
        }
      }
    }
  })
  const prepared: PreparedLocalSshPartition = {
    partition: derived.partition,
    targetId: input.targetId,
    browserProfileId: input.browserProfileId,
    proxyEndpoint
  }
  preparedByPartition.set(derived.partition, prepared)
  partitionBySession.set(session.fromPartition(derived.partition), derived.partition)
  ensureLocalSshWebRtcGuard()
  return prepared
}

function clearPartitionPolicies(partition: string): void {
  const binding = bindings.get(partition)
  if (binding && --binding.records > 0) {
    return
  }
  binding?.release()
  bindings.delete(partition)
  browserSessionRegistry.clearRoutePartitionPolicies(partition)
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
          clearPartitionPolicies(prepared.partition)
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
    await releaseEvictedBrowserRoutePartitionStorage(
      [...partitions],
      isBrowserRoutePartitionRetainedByAnyOwner
    )
    const targetIds = await browserSshTargetIds()
    const remaining = boundLocalSshBrowserPartitionsForProfile(targetIds, profileId).filter(
      (partition) => !partitions.has(partition)
    )
    if (remaining.length) {
      await releaseEvictedBrowserRoutePartitionStorage(
        remaining,
        isBrowserRoutePartitionRetainedByAnyOwner
      )
    }
  }
}
