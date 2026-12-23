import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { assertRuntimeStatusCompatible } from './runtime-protocol-compat'
import { callRuntimeEnvironmentWithRevision } from '../calls/runtime-rpc-environment-call'
import { unwrapRuntimeRpcResult } from '../calls/runtime-rpc-result'
import {
  compatibilityEntry,
  getCachedRuntimeCompatibilityCheck,
  notifyRuntimeCompatibilityStatusChanged,
  rememberRuntimeEnvironmentCompatibility,
  runtimeCompatibilityChecks
} from './runtime-compatibility-cache'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '../../../../../shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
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
    freshDirectStatus?: true
    sendQueuedAt?: number
    /** An automatic caller (a poll, a catalog load): its probe is tagged so too, and never wakes
     *  a WSL host its machine stopped idle (E9). A person's call probes untagged. */
    background?: boolean
  } = {}
): Promise<RuntimeStatus | null> {
  const background = options.background === true
  const freshDirectStatus = options.freshDirectStatus === true && !background
  const cached = getCachedRuntimeCompatibilityCheck(environmentId, options)
  // Join an automatic probe in main so its retry shares the same deadline as the send.
  if (cached && (!freshDirectStatus || cached.freshDirectStatus || cached.provenCompatible)) {
    try {
      await waitForPromiseWithSignal(cached.check, options.admissionSignal)
      return cached.status
    } catch (error) {
      // A probe that met the idle stop proves nothing about compatibility; a wake probes afresh.
      // So does an automatic probe's refusal for a person's call: it was never allowed to wake.
      if (!(options.wake && isIdleStopRefusal(error)) && !(cached.background && !background)) {
        throw error
      }
    }
  }
  const entry = compatibilityEntry()
  if (freshDirectStatus) {
    entry.freshDirectStatus = true
  }
  if (background) {
    entry.background = true
  }
  let verifiedDirectFailure = false
  const check = (async () => {
    const response = (await callRuntimeEnvironmentWithRevision({
      environmentId,
      method: 'status.get',
      params: undefined,
      timeoutMs: options.timeoutMs,
      expectedEnvironmentPairingRevision: options.expectedEnvironmentPairingRevision,
      wake: options.wake,
      personAsked: options.personAsked,
      ...(freshDirectStatus ? { freshDirectStatus: true } : {}),
      ...(background ? { background: true } : {})
    })) as RuntimeRpcResponse<RuntimeStatus>
    verifiedDirectFailure = !response.ok && response._meta?.freshDirectStatus === true
    const status = unwrapRuntimeRpcResult<RuntimeStatus>(response)
    assertRuntimeStatusCompatible(status)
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
    return entry.status
  } catch (error) {
    if (runtimeCompatibilityChecks.get(environmentId) === entry) {
      if (isIdleStopRefusal(error)) {
        // Never a cached verdict: the next user call's wake must probe again.
        runtimeCompatibilityChecks.delete(environmentId)
      } else {
        // Startup repo/group/folder bursts should pay one offline-host timeout, not three.
        entry.failedAt = Date.now()
        // The renderer's pairing list can be stale or still loading.
        if (!verifiedDirectFailure) {
          delete entry.freshDirectStatus
        }
      }
    }
    throw error
  }
}

export async function getRuntimeEnvironmentStatus(
  environmentId: string,
  timeoutMs?: number,
  wake?: boolean
): Promise<RuntimeStatus> {
  const trimmed = environmentId.trim()
  const entry = compatibilityEntry()
  // Publish before awaiting so concurrent cold capability reads share this status probe.
  const check = (async () => {
    const response = await window.api.runtimeEnvironments.call({
      selector: trimmed,
      method: 'status.get',
      timeoutMs,
      // Only an explicit act passes `wake` here.
      ...(wake ? { wake, personAsked: true } : {})
    })
    const status = unwrapRuntimeRpcResult<RuntimeStatus>(
      response as RuntimeRpcResponse<RuntimeStatus>
    )
    assertRuntimeStatusCompatible(status)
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
