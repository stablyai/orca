import { createContext, useContext, useMemo, type ReactNode } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  usePickedPreflightCardStatuses,
  type PreflightCardStatuses
} from '@/components/integrations/source-control/source-control-preflight-card-status'
import {
  isSameHost,
  NO_PICKED_HOST
} from '@/components/integrations/task-trackers/integration-card-connection'
import {
  usePickedHostJiraConnection,
  usePickedHostLinearConnection
} from '@/components/integrations/task-trackers/task-tracker-host-adapters'
import { useIntegrationProviderStatusRefresh } from '@/runtime/hosts/observations/use-integration-provider-status-refresh'
import { defaultScopeHost } from '@/runtime/hosts/selection/default-creation-host'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { useAppStoreKey } from '@/store/use-app-store-keys'

export type PickedLinearConnection = ReturnType<typeof usePickedHostLinearConnection>
export type PickedJiraConnection = ReturnType<typeof usePickedHostJiraConnection>

/** Each is undefined while the app's own store answers for the picked host. */
type PickedIntegrationConnections = {
  linear?: PickedLinearConnection
  jira?: PickedJiraConnection
  preflight?: PreflightCardStatuses
}

const PickedIntegrationConnectionsContext = createContext<PickedIntegrationConnections>({})

export function usePickedIntegrationConnections(): PickedIntegrationConnections {
  return useContext(PickedIntegrationConnectionsContext)
}

/** One read per picked host for every section of the Integrations page, so a key added in one shows in all. */
export function PickedIntegrationConnectionsProvider({
  hostScope,
  active,
  children
}: {
  hostScope: SettingsHostScope
  /** False while no section that reads them is mounted: nothing is asked of any host. */
  active: boolean
  children?: ReactNode
}): React.JSX.Element {
  const settings = useAppStoreKey('settings')
  const scope = active ? hostScope : NO_PICKED_HOST
  const reviewScope = active && isWebClientLocation() ? undefined : scope
  const usesStorePreflight = useIntegrationProviderStatusRefresh(scope, reviewScope)
  const preflight = usePickedPreflightCardStatuses(usesStorePreflight ? undefined : reviewScope)
  const pickedIsDefault =
    hostScope.available && isSameHost(hostScope.target, defaultScopeHost(settings))
  const trackerScope = pickedIsDefault ? NO_PICKED_HOST : scope
  const linear = usePickedHostLinearConnection(trackerScope)
  const jira = usePickedHostJiraConnection(trackerScope)
  const connections = useMemo(
    () => (pickedIsDefault ? { preflight } : { linear, jira, preflight }),
    [pickedIsDefault, linear, jira, preflight]
  )
  return (
    <PickedIntegrationConnectionsContext.Provider value={connections}>
      {children}
    </PickedIntegrationConnectionsContext.Provider>
  )
}
