import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { persistedUIValuesEqual } from '../../../../../shared/collections/persisted-ui-equality'

// Ignore checkedAt and hostCapacity, unread here and new on every probe, to preserve identity across probes; compare all other fields, including future ones.
export function runtimeEnvironmentStatusesEqual(
  left: RuntimeEnvironmentStatus,
  right: RuntimeEnvironmentStatus
): boolean {
  return persistedUIValuesEqual(comparedFields(left), comparedFields(right))
}

function comparedFields({ checkedAt: _checkedAt, status, ...rest }: RuntimeEnvironmentStatus) {
  if (!status) {
    return { ...rest, status }
  }
  const { hostCapacity: _hostCapacity, ...compared } = status
  return { ...rest, status: compared }
}
