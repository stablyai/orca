import { useState } from 'react'
import { useMountedRef } from '@/hooks/useMountedRef'
import { getLocalPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { localPreflightContextKey } from '@/runtime/hosts/preflight/local-preflight-context-key'
import { useAppStore } from '@/store/index'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import { getActiveWorkspaceOwnerTarget } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import { isSameHost, NO_PICKED_HOST } from '../task-trackers/integration-card-connection'
import { useHostIntegrationConnection } from '../task-trackers/use-host-integration-connection'
import { PREFLIGHT_ADAPTER } from './source-control-host-adapters'
import { getPreflightIntegrationStatuses } from './integrations-pane-status'
import type { PreflightStatusHost } from '@/store/slices/preflight/preflight'
import type {
  PreflightIntegrationStatuses,
  PreflightRefreshProvider
} from './integrations-pane-status'

type CliStatus = {
  installed?: boolean
  authenticated?: boolean
}

export type CliProviderCardState =
  | 'checking'
  | 'connected'
  | 'not-installed'
  | 'not-authenticated'
  | 'unavailable'

export function deriveCliProviderCardState(input: {
  cliStatus?: CliStatus
  preflightStatusAvailable: boolean
  preflightStatusChecked: boolean
  preflightStatusCurrent: boolean
  preflightStatusError: string | null
  preflightStatusLoading: boolean
}): CliProviderCardState {
  if (
    input.preflightStatusLoading ||
    !input.preflightStatusChecked ||
    !input.preflightStatusCurrent
  ) {
    return 'checking'
  }
  if (input.preflightStatusError !== null || !input.preflightStatusAvailable || !input.cliStatus) {
    return 'unavailable'
  }
  if (!input.cliStatus.installed) {
    return 'not-installed'
  }
  return input.cliStatus.authenticated ? 'connected' : 'not-authenticated'
}

export type PreflightCardStatuses = {
  statuses: PreflightIntegrationStatuses
  unavailable: boolean
  unreachableNote?: string | null
  usesStore: boolean
  /** The host the shown status came from; null until a current answer exists. */
  host: PreflightStatusHost | null
  refresh: () => void
}

export function usePreflightCardStatuses(
  provider: PreflightRefreshProvider,
  hostScope?: SettingsHostScope
): PreflightCardStatuses {
  const usesStore = useStorePreflightForHost(hostScope)
  const store = useStorePreflightCardStatuses(provider)
  const picked = useHostIntegrationConnection(
    usesStore ? NO_PICKED_HOST : (hostScope ?? NO_PICKED_HOST),
    PREFLIGHT_ADAPTER
  )
  if (usesStore || !hostScope) {
    return store
  }
  return {
    statuses: getPreflightIntegrationStatuses(picked.status, new Set()),
    unavailable: picked.unreachableNote !== null,
    unreachableNote: picked.unreachableNote,
    usesStore: false,
    host: { target: hostScope.target, followsWorkspace: false },
    refresh: picked.recheck
  }
}

export function useStorePreflightForHost(hostScope?: SettingsHostScope): boolean {
  return useAppStore(
    (s) =>
      !hostScope ||
      (hostScope.available &&
        isSameHost(
          hostScope.target,
          getActiveWorkspaceOwnerTarget(s) ?? defaultScopeHost(s.settings)
        ))
  )
}

function useStorePreflightCardStatuses(provider: PreflightRefreshProvider): PreflightCardStatuses {
  const preflightStatus = useAppStore((s) => s.preflightStatus)
  const preflightStatusChecked = useAppStore((s) => s.preflightStatusChecked)
  const preflightStatusContextKey = useAppStore((s) => s.preflightStatusContextKey)
  const preflightStatusError = useAppStore((s) => s.preflightStatusError)
  const preflightStatusLoading = useAppStore((s) => s.preflightStatusLoading)
  const refreshPreflightStatus = useAppStore((s) => s.refreshPreflightStatus)
  const preflightStatusHost = useAppStore((s) => s.preflightStatusHost)
  const expectedPreflightContextKey = useAppStore((s) =>
    localPreflightContextKey(getLocalPreflightContext(s))
  )
  const mountedRef = useMountedRef()
  const [refreshing, setRefreshing] = useState(false)
  const refreshingProviders: ReadonlySet<PreflightRefreshProvider> = refreshing
    ? new Set<PreflightRefreshProvider>([provider])
    : new Set<PreflightRefreshProvider>()
  const preflightCurrent = preflightStatusContextKey === expectedPreflightContextKey
  const unavailable =
    !preflightStatusLoading &&
    preflightStatusChecked &&
    preflightCurrent &&
    preflightStatusError !== null
  const statusInput =
    !preflightStatusLoading && preflightStatusChecked && preflightCurrent && !unavailable
      ? preflightStatus
      : null

  const refresh = (): void => {
    setRefreshing(true)
    void refreshPreflightStatus({ force: true, wakeWslDistro: true }).finally(() => {
      if (mountedRef.current) {
        setRefreshing(false)
      }
    })
  }

  return {
    statuses: getPreflightIntegrationStatuses(statusInput, refreshingProviders),
    unavailable,
    usesStore: true,
    // Why not cleared while loading: a same-host Re-check must not remount the card mid-edit.
    host: preflightStatusChecked && preflightCurrent ? preflightStatusHost : null,
    refresh
  }
}
