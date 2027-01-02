import { createContext, useContext } from 'react'
import type { JiraConnectResult } from '../../../../../shared/rpc-contract/jira/jira-rpc-results'
import {
  jiraConnectForTarget,
  jiraDisconnectForTarget,
  jiraTestConnectionForTarget
} from '@/runtime/jira/runtime-jira-client'
import { jiraStatusForTarget } from '@/runtime/jira/runtime-jira-project-client'
import type { LinearConnectResult } from '../../../../../shared/rpc-contract/linear/linear-rpc-results'
import {
  linearConnectForTarget,
  linearDisconnectForTarget,
  linearStatusOfHost,
  linearTestConnectionForTarget
} from '@/runtime/linear/runtime-linear-account-client'
import { withoutLinearAccountWorkspaces } from '@/store/slices/linear/linear-cache'
import { getLinearReadScope } from '@/store/slices/linear/linear-slice-scope'
import { publishLinearAccountStatus } from '@/store/slices/linear/linear-slice-status-actions'
import {
  clearJiraInflightRequests,
  EMPTY_JIRA_READ_CACHES,
  jiraStatusUpdate
} from '@/store/slices/jira/jira-read-coordination'
import type { JiraConnectArgs, JiraConnectionStatus } from '../../../../../shared/jira/jira-types'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import type { JiraConnectDialogHost } from './jira-connect-dialog'
import type { LinearApiKeyDialogHost } from './linear-api-key-dialog'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import type { PreflightCardStatuses } from '../source-control/source-control-preflight-card-status'
import {
  linearStatusWithAccess,
  NO_PICKED_HOST,
  type IntegrationCardConnection
} from './integration-card-connection'
import {
  useHostIntegrationConnection,
  type HostIntegrationAdapter,
  type HostIntegrationConnection
} from './use-host-integration-connection'

type HostLinearConnection = HostIntegrationConnection<
  LinearConnectionStatus,
  string,
  LinearConnectResult,
  string,
  string
>

type HostJiraConnection = HostIntegrationConnection<
  JiraConnectionStatus,
  JiraConnectArgs,
  JiraConnectResult,
  string,
  string | undefined
>

function withoutJiraSite(previous: JiraConnectionStatus, siteId?: string): JiraConnectionStatus {
  const sites = siteId ? (previous.sites ?? []).filter((site) => site.id !== siteId) : []
  const active = sites.find((site) => site.id === previous.activeSiteId) ?? sites[0] ?? null
  return {
    ...previous,
    connected: sites.length > 0,
    viewer: active
      ? {
          accountId: active.accountId,
          displayName: active.displayName,
          email: active.email || null
        }
      : null,
    sites,
    activeSiteId: active?.id ?? null,
    selectedSiteId:
      previous.selectedSiteId === 'all'
        ? sites.length > 0
          ? 'all'
          : null
        : previous.selectedSiteId && sites.some((site) => site.id === previous.selectedSiteId)
          ? previous.selectedSiteId
          : (active?.id ?? null),
    ...(sites.length === 0 ? { credentialError: undefined, credentialProtection: null } : {})
  }
}

const LINEAR_ADAPTER: HostIntegrationAdapter<
  LinearConnectionStatus,
  string,
  LinearConnectResult,
  string,
  string
> = {
  integration: 'linear',
  refreshOnReconnect: true,
  afterChange: (contextKey, change) => {
    const { linearStatus, linearStatusContextKey, settings } = useAppStore.getState()
    // The read below can fail, and a removed account must not outlast that.
    if (linearStatusContextKey === contextKey) {
      const scope = getLinearReadScope(settings)
      const next = change(linearStatus)
      publishLinearAccountStatus(useAppStore.setState, useAppStore.getState, scope, next)
    }
    void appStoreActions.checkLinearConnection(true)
  },
  notConnected: { connected: false, viewer: null },
  readStatus: linearStatusOfHost,
  connect: linearConnectForTarget,
  test: linearTestConnectionForTarget,
  disconnect: linearDisconnectForTarget,
  afterConnect: (result, status) => (result.ok ? linearStatusWithAccess(status, result) : status),
  // A passing test can re-file the key under another workspace.
  afterTest: (result, workspaceId, status) =>
    result.ok
      ? linearStatusWithAccess(
          result.workspace && result.workspace.id !== workspaceId
            ? withoutLinearAccountWorkspaces(status, [workspaceId])
            : status,
          result
        )
      : status,
  // Only the host knows whether the failure flagged the saved login.
  rereadAfterTest: (result) => !result.ok,
  afterDisconnect: (workspaceId, status) => withoutLinearAccountWorkspaces(status, [workspaceId]),
  failedResult: (error) => ({ ok: false, error }),
  updateHostToChange: (t, host) =>
    t(
      'components.integrations.linear.updateHostToChange',
      'To change Linear access from here, update Orca on {{host}}',
      { host }
    ),
  hostUnreachable: (t, host) =>
    t('components.integrations.hostUnreachable', "Couldn't reach {{host}}", { host })
}

const JIRA_ADAPTER: HostIntegrationAdapter<
  JiraConnectionStatus,
  JiraConnectArgs,
  JiraConnectResult,
  string,
  string | undefined
> = {
  integration: 'jira',
  refreshOnReconnect: true,
  afterChange: (contextKey, change) => {
    const { jiraStatus, jiraStatusContextKey } = useAppStore.getState()
    if (jiraStatusContextKey === contextKey) {
      const next = change(jiraStatus)
      clearJiraInflightRequests()
      useAppStore.setState((s) => jiraStatusUpdate(s, contextKey, next, EMPTY_JIRA_READ_CACHES))
    }
    void appStoreActions.checkJiraConnection()
  },
  notConnected: { connected: false, viewer: null },
  readStatus: jiraStatusForTarget,
  connect: jiraConnectForTarget,
  test: jiraTestConnectionForTarget,
  disconnect: jiraDisconnectForTarget,
  afterConnect: (_, status) => status,
  // jira.connect returns only a viewer; re-read the host for the stored site entry and protection.
  rereadAfterConnect: (result) => result.ok,
  afterTest: (_, _siteId, status) => status,
  // Only the host knows whether the test refused the saved login or cleared a refusal.
  rereadAfterTest: () => true,
  afterDisconnect: (siteId, status) => withoutJiraSite(status, siteId),
  // Recompute aggregate plaintext protection only when another site stays after removing a site.
  rereadAfterDisconnect: (siteId, status) =>
    Boolean(siteId) &&
    status.credentialProtection === 'plaintext' &&
    (status.sites?.length ?? 0) > 1,
  failedResult: (error) => ({ ok: false, error }),
  updateHostToChange: (t, host) =>
    t(
      'components.integrations.jira.updateHostToChange',
      'To change Jira access from here, update Orca on {{host}}',
      { host }
    ),
  hostUnreachable: (t, host) =>
    t('components.integrations.hostUnreachable', "Couldn't reach {{host}}", { host })
}

/** Linear access on the host the Settings picker names. */
function useHostLinearConnection(hostScope: SettingsHostScope): HostLinearConnection {
  return useHostIntegrationConnection(hostScope, LINEAR_ADAPTER)
}

/** Jira access on the host the Settings picker names. */
function useHostJiraConnection(hostScope: SettingsHostScope): HostJiraConnection {
  return useHostIntegrationConnection(hostScope, JIRA_ADAPTER)
}

function toPickedCardConnection<
  Status extends { connected: boolean },
  ConnectArg,
  ConnectResult extends { ok: boolean; error?: string },
  TestArg,
  DisconnectArg,
  DialogHost
>(
  hostScope: SettingsHostScope,
  host: HostIntegrationConnection<Status, ConnectArg, ConnectResult, TestArg, DisconnectArg>,
  dialogHost: DialogHost
): IntegrationCardConnection<Status, TestArg, DisconnectArg, DialogHost> {
  return {
    // A removed host closes its open dialog like a host switch does.
    hostKey: hostScope.available ? host.hostKey : 'unavailable',
    status: host.status,
    checking: host.checking,
    connected: host.unreachableNote === null && host.status.connected,
    unreachableNote: host.unreachableNote,
    canRecheck: hostScope.available,
    writeBlockedNote: host.writeBlockedNote,
    recheck: host.recheck,
    rechecking: host.rechecking,
    test: host.test,
    disconnect: host.disconnect,
    dialogHost
  }
}

export function usePickedHostLinearConnection(
  hostScope: SettingsHostScope
): IntegrationCardConnection<LinearConnectionStatus, string, string, LinearApiKeyDialogHost> {
  const host = useHostLinearConnection(hostScope)
  return toPickedCardConnection(hostScope, host, {
    label: host.hostLabel,
    remote: host.remote,
    connect: host.connect
  })
}

export function usePickedHostJiraConnection(
  hostScope: SettingsHostScope
): IntegrationCardConnection<
  JiraConnectionStatus,
  string,
  string | undefined,
  JiraConnectDialogHost
> {
  const host = useHostJiraConnection(hostScope)
  return toPickedCardConnection(hostScope, host, {
    label: host.hostLabel,
    remote: host.remote,
    supportsScopedTokens: !host.remote || host.status.supportsScopedTokens === true,
    connect: host.connect
  })
}

/** Access on the picked host; each is undefined while the app's own store answers for it. */
type PickedIntegrationConnections = {
  target: RuntimeClientTarget
  linear?: ReturnType<typeof usePickedHostLinearConnection>
  jira?: ReturnType<typeof usePickedHostJiraConnection>
  preflight?: PreflightCardStatuses
}

export const PickedIntegrationConnectionsContext = createContext<PickedIntegrationConnections>({
  target: NO_PICKED_HOST.target
})

export function usePickedIntegrationConnections(): PickedIntegrationConnections {
  return useContext(PickedIntegrationConnectionsContext)
}
