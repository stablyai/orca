import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import {
  captureRuntimeEnvironmentRequestRevision,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision
} from '../environment-revisions/runtime-environment-revision'
import { runtimeEnvironmentPairingChangedError } from '../environment-revisions/runtime-environment-pairing-refresh'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  canJoinCompatibilityCheck,
  runtimeCompatibilityChecks,
  RUNTIME_CAPABILITY_STATUS_TTL_MS
} from './runtime-compatibility-cache'
import { getRuntimeEnvironmentStatus, isIdleStopRefusal } from './runtime-compatibility-probe'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../../shared/concurrency/abort-signal-reason'

export async function runtimeEnvironmentSupportsCapability(
  environmentId: string,
  capability: RuntimeCapability,
  timeoutMs?: number,
  admissionSignal?: AbortSignal,
  background?: boolean
): Promise<boolean> {
  const { supported } = await resolveRuntimeEnvironmentCapabilities(
    environmentId,
    [capability],
    timeoutMs,
    undefined,
    { admissionSignal, background }
  )
  return supported[0]
}

export async function runtimeEnvironmentSupportsCapabilities(
  environmentId: string,
  capabilities: readonly RuntimeCapability[],
  timeoutMs?: number,
  /** Capabilities whose absence keeps the cached status, so an older host isn't asked again each
   *  read; an upgrade still shows once that status expires. */
  optional: readonly RuntimeCapability[] = []
): Promise<boolean[]> {
  return (
    await resolveRuntimeEnvironmentCapabilities(environmentId, capabilities, timeoutMs, optional)
  ).supported
}

export type RuntimeCapabilityProof = {
  supported: boolean
  runtimeId: string
  pairingRevision: number | undefined
}

/** A capability answer bound to the runtime and pairing that gave it, so a call can be pinned to them. */
export async function runtimeEnvironmentCapabilityProof(
  environmentId: string,
  capability: RuntimeCapability,
  timeoutMs?: number,
  options?: { wake?: boolean; background?: boolean }
): Promise<RuntimeCapabilityProof> {
  const trimmed = environmentId.trim()
  const pairingId = pairingEnvironmentId(trimmed)
  const pairingRevision = captureRuntimeEnvironmentRequestRevision(pairingId)
  const { supported, status } = await resolveRuntimeEnvironmentCapabilities(
    trimmed,
    [capability],
    timeoutMs,
    undefined,
    options
  )
  // A re-pair while the status was in flight voids its answer, negative included.
  if (
    resolveContinuedRuntimeEnvironmentRevision(pairingId, pairingRevision) !==
    getRuntimeEnvironmentRevision(pairingId)
  ) {
    throw runtimeEnvironmentPairingChangedError()
  }
  return { supported: supported[0], runtimeId: status.runtimeId, pairingRevision }
}

async function resolveRuntimeEnvironmentCapabilities(
  environmentId: string,
  capabilities: readonly RuntimeCapability[],
  timeoutMs?: number,
  optional: readonly RuntimeCapability[] = [],
  {
    admissionSignal,
    wake,
    background
  }: { admissionSignal?: AbortSignal; wake?: boolean; background?: boolean } = {}
): Promise<{ supported: boolean[]; status: RuntimeStatus }> {
  const readSupported = (status: RuntimeStatus) =>
    capabilities.map(
      (capability) => Array.isArray(status.capabilities) && status.capabilities.includes(capability)
    )
  const missesRequired = (supported: readonly boolean[]): boolean =>
    supported.some((ok, index) => !ok && !optional.includes(capabilities[index]!))
  const readFreshCached = (entry: ReturnType<typeof runtimeCompatibilityChecks.get>) => {
    if (
      !entry?.status ||
      entry.statusCheckedAt === null ||
      Date.now() - entry.statusCheckedAt >= RUNTIME_CAPABILITY_STATUS_TTL_MS
    ) {
      return null
    }
    const supported = readSupported(entry.status)
    if (missesRequired(supported)) {
      // Keep protocol proof for this legacy call; next capability decision must observe in-place upgrades.
      entry.statusCheckedAt = null
    }
    return { supported, status: entry.status }
  }
  const trimmed = environmentId.trim()
  const cached = runtimeCompatibilityChecks.get(trimmed)
  // Capability reads must discard rejected probes like ordinary RPCs or a recovered host stays blocked until failure TTL.
  if (cached && cached.failedAt === null && canJoinCompatibilityCheck(cached)) {
    let cachedError: unknown = null
    let failed = false
    let failedEntry = cached
    try {
      await waitForPromiseWithSignal(cached.check, admissionSignal)
    } catch (error) {
      // A background refusal says nothing about a foreground caller's ability to wake the host.
      if (background || !cached.background) {
        cachedError = error
        failed = true
        failedEntry = cached
      }
    }
    let current = runtimeCompatibilityChecks.get(trimmed)
    // Join any sibling refresh already started while we awaited instead of duplicating status.get.
    if (
      current &&
      current !== cached &&
      current.failedAt === null &&
      canJoinCompatibilityCheck(current)
    ) {
      const sibling = current
      try {
        await waitForPromiseWithSignal(sibling.check, admissionSignal)
        current = runtimeCompatibilityChecks.get(trimmed)
      } catch (error) {
        if (background || !sibling.background) {
          if (failed) {
            throw cachedError
          }
          cachedError = error
          failed = true
          failedEntry = sibling
        }
      }
    }
    const fresh = !failed || current !== cached ? readFreshCached(current) : null
    if (fresh) {
      return fresh
    }
    if (
      failed &&
      failedEntry.statusCheckedAt === null &&
      !(wake && (failedEntry.background || isIdleStopRefusal(cachedError)))
    ) {
      throw cachedError
    }
    // Fall through to a fresh status.get that refreshes the cache.
  }
  throwIfSignalAborted(admissionSignal)
  const status = await waitForPromiseWithSignal(
    getRuntimeEnvironmentStatus(trimmed, timeoutMs, wake, background),
    admissionSignal
  )
  const supported = readSupported(status)
  const resolved = runtimeCompatibilityChecks.get(trimmed)
  // Why runtimeId: a status publication may have replaced the entry with its own copy.
  if (missesRequired(supported) && resolved?.status?.runtimeId === status.runtimeId) {
    resolved.statusCheckedAt = null
  }
  return { supported, status }
}

export async function assertRuntimeEnvironmentCapability(
  environmentId: string,
  capability: RuntimeCapability,
  message: string,
  timeoutMs?: number
): Promise<void> {
  if (!(await runtimeEnvironmentSupportsCapability(environmentId, capability, timeoutMs))) {
    throw new Error(message)
  }
}
