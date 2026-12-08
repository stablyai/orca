import { useSyncExternalStore } from 'react'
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
  return useSyncExternalStore(
    (onChange) =>
      subscribeRuntimeCompatibilityStatus((changed) => {
        if (changed === '' || changed === environmentId?.trim()) {
          onChange()
        }
      }),
    () => (environmentId ? isProjectScopedRuntimeEnvironment(environmentId) : false)
  )
}
