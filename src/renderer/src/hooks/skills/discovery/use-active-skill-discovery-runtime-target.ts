import { useMemo } from 'react'
import { getSingleFocusedRuntimeEnvironmentId } from '@/lib/workspace/ownership/single-runtime-legacy-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** Names the active target by value; null is the local host, undefined is not yet resolved. */
export function useActiveSkillDiscoveryOwnerKey(enabled = true): string | null | undefined {
  // Select resolved ID rather than input arrays so equal host refreshes cannot restart discovery scans.
  return useAppStoreFieldsWhen(
    enabled,
    ['runtimeEnvironmentCatalogSettled', 'runtimeEnvironments', 'settings'],
    (state) => {
      // Undefined pauses discovery. Null selects the local host after the catalog settles.
      if (!state.runtimeEnvironmentCatalogSettled) {
        return undefined
      }
      const environmentId = getSingleFocusedRuntimeEnvironmentId(state)
      return environmentId
        ? formatOwnerKey(
            environmentId,
            getPairingRevision(state.runtimeEnvironments, environmentId)
          )
        : null
    },
    undefined
  )
}

/** Use install’s single-focused-runtime resolver so scan and install target the same proven host; ambiguous runtime ownership must not show misleading client-scan negatives (#6789). */
export function useActiveSkillDiscoveryRuntimeTarget(enabled = true): RuntimeClientTarget | null {
  const ownerKey = useActiveSkillDiscoveryOwnerKey(enabled)
  return useMemo(
    () =>
      ownerKey === undefined ? null : runtimeTargetForOwnerEnvironment(parseOwnerKey(ownerKey)),
    [ownerKey]
  )
}

// Include pairing revision: a same-ID new peer owns different disk and needs a fresh discovery target.
function formatOwnerKey(environmentId: string, pairingRevision: number | undefined): string {
  return `${pairingRevision ?? ''}:${environmentId}`
}

function parseOwnerKey(ownerKey: string | null): string | null {
  return ownerKey === null ? null : ownerKey.slice(ownerKey.indexOf(':') + 1)
}

function getPairingRevision(
  environments: readonly { id: string; createdAt: number; pairingRevision?: number }[],
  environmentId: string
): number | undefined {
  const environment = environments.find((entry) => entry.id === environmentId)
  return environment ? (environment.pairingRevision ?? environment.createdAt) : undefined
}
