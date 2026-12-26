import { useEffect, useState } from 'react'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { useRuntimeHostStatusSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import {
  getRuntimeTargetHostId,
  runtimeTargetEnvironmentId,
  runtimeTargetForOwnerEnvironment
} from '@/runtime/rpc/targets/runtime-client-target'
import { isConnectedRuntimeHostState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import type { WorktreeVisibilitySnapshot } from '@/store/slices/settings/worktree-visibility-owner-settings'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { appStoreActions } from '@/store/actions'

export function useWorktreeVisibilityDefaults(scope: SettingsHostScope): {
  loading: boolean
  /** The host never answered; distinct from null defaults, which mean an older host. */
  unavailable: boolean
  defaults: WorktreeVisibilityDefaults | undefined
  sourceDefaultsSupported: boolean
} {
  const ownerHostId = getRuntimeTargetHostId(scope.target)
  const environmentId = runtimeTargetEnvironmentId(scope.target)
  const load = appStoreActions.loadWorktreeVisibilityDefaults
  const defaults = useAppStoreEntry('worktreeVisibilityDefaultsByHost', ownerHostId)
  const connected = useRuntimeHostStatusSelector(environmentId, (entry) =>
    isConnectedRuntimeHostState(runtimeHostConnectionStateForEntry(entry))
  )
  const [loaded, setLoaded] = useState<{
    ownerHostId: ExecutionHostId
    snapshot: WorktreeVisibilitySnapshot
  } | null>(null)
  const { available } = scope
  useEffect(() => {
    if (!available) {
      return
    }
    let current = true
    void load(runtimeTargetForOwnerEnvironment(environmentId)).then((snapshot) => {
      if (current) {
        // A failed reload (e.g. a reconnect flap) keeps the controls that already loaded.
        setLoaded((prev) =>
          snapshot.defaults === undefined && prev?.ownerHostId === ownerHostId
            ? prev
            : { ownerHostId, snapshot }
        )
      }
    })
    return () => {
      current = false
    }
  }, [available, connected, environmentId, load, ownerHostId])

  const snapshot = available && loaded?.ownerHostId === ownerHostId ? loaded.snapshot : null
  return {
    loading: available && !snapshot,
    unavailable: snapshot?.defaults === undefined,
    defaults: snapshot?.defaults ? (defaults ?? snapshot.defaults) : undefined,
    sourceDefaultsSupported: snapshot?.sourceDefaultsSupported ?? false
  }
}
