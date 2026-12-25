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
const counted = new Map<string, string>()
const watchedResume = new WeakSet<object>()
let systemResumes = 0

onRuntimeEnvironmentsRetired((ids) => {
  for (const id of ids) {
    counted.delete(id)
  }
})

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
  if (counted.get(id) === contact) {
    return null
  }
  const onResume = globalThis.window?.api?.ui?.onSystemResumed
  if (onResume && !watchedResume.has(onResume)) {
    watchedResume.add(onResume)
    onResume(() => {
      systemResumes += 1
    })
  }
  const startedAt = performance.now()
  const resumesAtStart = systemResumes
  return (ok: boolean, error?: unknown): void => {
    if (
      !(ok ? isHostCatalogIdentityCurrent(get(), fence) : isHostCatalogFenceCurrent(get, fence)) ||
      contactOf(get, id) !== contact ||
      counted.get(id) === contact
    ) {
      return
    }
    const elapsed = performance.now() - startedAt
    const fresh =
      systemResumes === resumesAtStart && elapsed >= 0 && elapsed <= HOST_FOLDERS_STALE_MS
    if (
      !ok &&
      (!fresh ||
        error instanceof RuntimeConnectionChangedBeforeSendError ||
        (error instanceof Error && error.name === 'AbortError'))
    ) {
      return
    }
    counted.set(id, contact)
    if (fresh) {
      send(
        ok
          ? { kind: 'host_folders', band: bandFor(elapsed) }
          : { kind: 'host_folders_failed', reason: failureReason(error) }
      )
    }
  }
}
