import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { assertRuntimeStatusCompatible } from './runtime-protocol-compat'
import { callRuntimeEnvironmentWithRevision } from '../calls/runtime-rpc-environment-call'
import { isRelayedHostCatchUpRead } from '../calls/runtime-rpc-background-read'
import { unwrapRuntimeRpcResult } from '../calls/runtime-rpc-result'
import {
  canJoinCompatibilityCheck,
  compatibilityEntry,
  getCachedRuntimeCompatibilityCheck,
  notifyRuntimeCompatibilityStatusChanged,
  rememberRuntimeEnvironmentCompatibility,
  runtimeCompatibilityChecks
} from './runtime-compatibility-cache'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import { isWslOrcadEnvironmentId } from '#shared/remote-runtime/wsl-hosts/wsl-host-environment-id'
import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'

export function isIdleStopRefusal(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === RUNTIME_IDLE_STOPPED_ERROR_CODE
  )
}

export async function ensureRuntimeEnvironmentCompatible(
  environmentId: string,
  options: {
    timeoutMs?: number
    reuseRecentCompatibilityFailure?: boolean
    expectedEnvironmentPairingRevision?: number
    admissionSignal?: AbortSignal
    /** The caller's own wake intent: the probe is what reaches an idle-stopped WSL host first. */
    wake?: boolean
    /** The caller's own explicit act: the probe is also what first meets a host that is down. */
    personAsked?: boolean
    directSendQueuedAt?: number
    /** An automatic caller (a poll, a catalog load): its probe is tagged so too, and never wakes
     *  a WSL host its machine stopped idle. A person's call probes untagged. */
    background?: boolean
    onAdmissionSource?: (fromCache: boolean) => void
  } = {}
): Promise<RuntimeStatus | null> {
  const background = options.background === true
  const queuedAt =
    !background && Number.isFinite(options.directSendQueuedAt)
      ? options.directSendQueuedAt
      : undefined
  const cached = getCachedRuntimeCompatibilityCheck(environmentId, options)
  if (cached && canJoinCompatibilityCheck(cached, queuedAt)) {
    try {
      await waitForPromiseWithSignal(cached.check, options.admissionSignal)
      options.onAdmissionSource?.(true)
      return cached.status
    } catch (error) {
      // A probe that met the idle stop proves nothing about compatibility; a wake probes afresh.
      // So does an automatic probe's refusal for a person's call: it was never allowed to wake.
      // And a failed wake's error is its own caller's: a joiner asks whether the host is still idle.
      if (
        !(options.wake && isIdleStopRefusal(error)) &&
        !(cached.background && !background) &&
        !(cached.wslWake && !options.wake)
      ) {
        throw error
      }
    }
  }
  const entry = compatibilityEntry()
  entry.directSendQueuedAt = queuedAt
  if (background) {
    entry.background = true
  }
  if (options.wake && isWslOrcadEnvironmentId(environmentId)) {
    entry.wslWake = true
  }
  const check = (async () => {
    const response = await callRuntimeEnvironmentWithRevision({
      environmentId,
      method: 'status.get',
      params: undefined,
      timeoutMs: options.timeoutMs,
      expectedEnvironmentPairingRevision: options.expectedEnvironmentPairingRevision,
      wake: options.wake,
      personAsked: options.personAsked,
      directSendQueuedAt: queuedAt,
      ...(background ? { background: true } : {})
    })
    const status = unwrapRuntimeRpcResult<RuntimeStatus>(
      response as RuntimeRpcResponse<RuntimeStatus>
    )
    assertRuntimeStatusCompatible(status, environmentId)
    entry.status = status
    entry.statusCheckedAt = Date.now()
    entry.statusObservedAt = entry.statusCheckedAt
    notifyRuntimeCompatibilityStatusChanged(environmentId)
  })()
  entry.check = check
  rememberRuntimeEnvironmentCompatibility(environmentId, entry)
  try {
    await check
    if (runtimeCompatibilityChecks.get(environmentId) === entry) {
      entry.provenCompatible = true
    }
    options.onAdmissionSource?.(false)
    return entry.status
  } catch (error) {
    if (runtimeCompatibilityChecks.get(environmentId) === entry) {
      if (isIdleStopRefusal(error)) {
        // Never a cached verdict: the next user call's wake must probe again.
        runtimeCompatibilityChecks.delete(environmentId)
      } else {
        // Startup repo/group/folder bursts should pay one offline-host timeout, not three.
        entry.failedAt = Date.now()
      }
    }
    throw error
  } finally {
    entry.previousFailure = undefined
  }
}

export async function getRuntimeEnvironmentStatus(
  environmentId: string,
  timeoutMs?: number,
  wake?: boolean,
  background?: boolean
): Promise<RuntimeStatus> {
  const trimmed = environmentId.trim()
  const entry = compatibilityEntry()
  if (!wake && (background || isRelayedHostCatchUpRead(trimmed, 'status.get'))) {
    entry.background = true
  }
  if (wake && isWslOrcadEnvironmentId(trimmed)) {
    entry.wslWake = true
  }
  // Publish before awaiting so concurrent cold capability reads share this status probe.
  const check = (async () => {
    const response = await window.api.runtimeEnvironments.call({
      selector: trimmed,
      method: 'status.get',
      timeoutMs,
      ...(entry.background ? { background: true, wake: false } : {}),
      // Only an explicit act passes `wake` here.
      ...(wake ? { wake, personAsked: true } : {})
    })
    const status = unwrapRuntimeRpcResult<RuntimeStatus>(
      response as RuntimeRpcResponse<RuntimeStatus>
    )
    assertRuntimeStatusCompatible(status, trimmed)
    entry.status = status
    entry.statusCheckedAt = Date.now()
    entry.statusObservedAt = entry.statusCheckedAt
    entry.provenCompatible = true
    notifyRuntimeCompatibilityStatusChanged(trimmed)
  })()
  entry.check = check
  rememberRuntimeEnvironmentCompatibility(trimmed, entry)
  try {
    await check
  } catch (error) {
    // Always-refetched probe failures must not remain cached verdicts; let next call retry.
    if (runtimeCompatibilityChecks.get(trimmed) === entry) {
      runtimeCompatibilityChecks.delete(trimmed)
    }
    throw error
  }
  if (!entry.status) {
    // Unreachable: a resolved probe always assigns status; narrows the type.
    throw new Error('Runtime status probe resolved without a status.')
  }
  return entry.status
}
