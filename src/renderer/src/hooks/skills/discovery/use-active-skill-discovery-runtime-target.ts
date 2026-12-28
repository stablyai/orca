import { useMemo } from 'react'
import { getSingleFocusedRuntimeEnvironmentId } from '@/lib/workspace/ownership/single-runtime-legacy-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'

/** Use install’s single-focused-runtime resolver so scan and install target the same proven host; ambiguous runtime ownership must not show misleading client-scan negatives (#6789). */
export function useActiveSkillDiscoveryRuntimeTarget(enabled = true): RuntimeClientTarget | null {
  // Select resolved ID rather than input arrays so equal host refreshes cannot restart discovery scans.
  const ownerKey = useAppStoreFieldsWhen(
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
  return useMemo(() => (ownerKey === undefined ? null : targetForOwnerKey(ownerKey)), [ownerKey])
}

const targetsByOwnerKey = new Map<string | null, RuntimeClientTarget>()

/** One object per host and pairing, so switching away and back compares equal. */
function targetForOwnerKey(ownerKey: string | null): RuntimeClientTarget {
  const target =
    targetsByOwnerKey.get(ownerKey) ?? runtimeTargetForOwnerEnvironment(parseOwnerKey(ownerKey))
  targetsByOwnerKey.set(ownerKey, target)
  return target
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
