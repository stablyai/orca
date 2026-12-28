import { errorMessage } from '../../../../shared/errors/error-message'
import { runtimeHostStatusBlockedReason } from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type {
  HostFoldersFailureReason,
  HostFoldersTimingBand
} from '../../../../shared/telemetry/schemas/telemetry-open-performance-schemas'
import {
  RuntimeConnectionChangedBeforeSendError,
  RuntimeRpcCallError
} from '../../runtime/rpc/calls/runtime-rpc-result'
import { onRuntimeEnvironmentsRetired } from '../../runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  type HostCatalogFence,
  isHostCatalogFenceCurrent,
  isHostCatalogIdentityCurrent
} from '../host-catalog/host-catalog-fence'
import { getRuntimeEnvironmentConnectionGeneration } from '../slices/runtime-status/runtime-status-connection-generation'
import type { AppStoreGet } from '../types'

// Paired list RPCs have a 15 s timeout (plus compatibility check); longer waits span sleep or a clock jump.
const HOST_FOLDERS_STALE_MS = 35_000
const attempts = new Map<
  string,
  { contact: string; startedAt: number; resumes: number; counted: boolean }
>()
const watchedResume = new WeakSet<object>()
let systemResumes = 0

onRuntimeEnvironmentsRetired((ids) => ids.forEach((id) => attempts.delete(id)))

const contactOf = (get: AppStoreGet, id: string): string =>
  `${getRuntimeEnvironmentConnectionGeneration(id)}:${get().runtimeStatusByEnvironmentId?.get(id)?.hostContactEpoch ?? 0}`

const bandFor = (ms: number): HostFoldersTimingBand =>
  ms < 1_000 ? 'lt_1s' : ms < 3_000 ? 'lt_3s' : ms < 10_000 ? 'lt_10s' : 'over_10s'

function failureReason(error: unknown): HostFoldersFailureReason {
  if (error instanceof RuntimeRpcCallError) {
    if (error.code === 'runtime_timeout' || error.code === 'timeout') {
      return 'timed_out'
    }
    if (runtimeHostStatusBlockedReason(error.response) !== null) {
      return 'refused'
    }
  }
  return /timed out|timeout/i.test(errorMessage(error)) ? 'timed_out' : 'unreachable'
}

export function beginHostFoldersLoad(get: AppStoreGet, fence: HostCatalogFence) {
  const send = globalThis.window?.api?.telemetryCountOpen
  if (!send || fence.target.kind !== 'environment') {
    return null
  }
  const id = fence.target.environmentId
  const contact = contactOf(get, id)
  let attempt = attempts.get(id)
  if (attempt?.contact !== contact) {
    const onResume = globalThis.window?.api?.ui?.onSystemResumed
    if (onResume && !watchedResume.has(onResume)) {
      watchedResume.add(onResume)
      onResume(() => {
        systemResumes += 1
      })
    }
    attempt = { contact, startedAt: performance.now(), resumes: systemResumes, counted: false }
    attempts.set(id, attempt)
  } else if (attempt.counted) {
    return null
  }
  return (ok: boolean, error?: unknown): void => {
    if (
      !(ok ? isHostCatalogIdentityCurrent(get(), fence) : isHostCatalogFenceCurrent(get, fence)) ||
      contactOf(get, id) !== contact ||
      attempts.get(id) !== attempt ||
      attempt.counted
    ) {
      return
    }
    const elapsed = performance.now() - attempt.startedAt
    const fresh =
      systemResumes === attempt.resumes && elapsed >= 0 && elapsed <= HOST_FOLDERS_STALE_MS
    if (
      !ok &&
      (!fresh ||
        error instanceof RuntimeConnectionChangedBeforeSendError ||
        (error instanceof Error && error.name === 'AbortError'))
    ) {
      return
    }
    attempt.counted = true
    if (fresh) {
      send(
        ok
          ? { kind: 'host_folders', band: bandFor(elapsed) }
          : { kind: 'host_folders_failed', reason: failureReason(error) }
      )
    }
  }
}
