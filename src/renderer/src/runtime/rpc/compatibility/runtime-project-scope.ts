import { useCallback, useMemo, useSyncExternalStore } from 'react'
import {
  projectScopedMethodDenial,
  sharedRepoIdsOfStatus,
  statusOffersMethod
} from '../../../../../shared/remote-runtime/pairing/project-scoped-method-names'
import type { RuntimeRpcFailure } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  runtimeCompatibilityChecks,
  subscribeRuntimeCompatibilityStatus
} from './runtime-compatibility-cache'

// A connection limited to shared projects (runtime-project-access.ts), as its last status said. The
// host enforces it; the client reads it to leave out what it would refuse instead of asking.

/** The shared repo ids of a limited connection, or null for full access or before its first status. */
export function runtimeEnvironmentSharedRepoIds(environmentId: string): readonly string[] | null {
  return sharedRepoIdsOfStatus(runtimeCompatibilityChecks.get(environmentId.trim())?.status)
}

export function isProjectScopedRuntimeEnvironment(environmentId: string): boolean {
  return runtimeEnvironmentSharedRepoIds(environmentId) !== null
}

/** False only when the environment's last status proves a limited connection without `method`. */
export function runtimeEnvironmentOffers(environmentId: string, method: string): boolean {
  return statusOffersMethod(runtimeCompatibilityChecks.get(environmentId.trim())?.status, method)
}

/** The host's own refusal of a method a limited connection is never offered, without the round trip. */
export function notSharedFailure(method: string): RuntimeRpcFailure {
  return {
    id: 'not-shared',
    ok: false,
    error: { code: 'forbidden', message: projectScopedMethodDenial(method) },
    _meta: { runtimeId: null }
  }
}

/** Re-renders when the environment's status changes; false for null (no remote environment). */
export function useProjectScopedRuntimeEnvironment(environmentId: string | null): boolean {
  // Stable per environment, or React would drop and re-add the listener on every render.
  const subscribe = useCallback(
    (onChange: () => void) =>
      subscribeRuntimeCompatibilityStatus((changed) => {
        if (changed === '' || changed === environmentId?.trim()) {
          onChange()
        }
      }),
    [environmentId]
  )
  return useSyncExternalStore(subscribe, () =>
    environmentId ? isProjectScopedRuntimeEnvironment(environmentId) : false
  )
}

const subscribeAnyStatus = (onChange: () => void): (() => void) =>
  subscribeRuntimeCompatibilityStatus(() => onChange())

/** Which of `environmentIds` are limited connections, re-rendering as their statuses change. */
export function useProjectScopedRuntimeEnvironmentIds(
  environmentIds: readonly string[]
): ReadonlySet<string> {
  // Joined, so the snapshot is the same value until a status changes it.
  const scoped = useSyncExternalStore(subscribeAnyStatus, () =>
    environmentIds.filter(isProjectScopedRuntimeEnvironment).join('\n')
  )
  return useMemo(() => new Set(scoped ? scoped.split('\n') : []), [scoped])
}
