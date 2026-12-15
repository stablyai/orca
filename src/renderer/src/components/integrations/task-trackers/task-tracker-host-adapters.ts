import {
  type JiraConnectResult,
  jiraConnectForTarget,
  jiraDisconnectForTarget,
  jiraTestConnectionForTarget
} from '@/runtime/jira/runtime-jira-client'
import { jiraStatusForTarget } from '@/runtime/jira/runtime-jira-project-client'
import type { LinearConnectResult } from '@/runtime/linear/runtime-linear-client'
import {
  linearConnectForTarget,
  linearDisconnectForTarget,
  linearStatusOfHost,
  linearTestConnectionForTarget
} from '@/runtime/linear/runtime-linear-account-client'
import {
  looksLikeAuthError,
  withoutLinearAccountWorkspaces
} from '@/store/slices/linear/linear-cache'
import type { JiraConnectArgs, JiraConnectionStatus } from '../../../../../shared/jira/jira-types'
import type { LinearConnectionStatus } from '../../../../../shared/linear/workspace-types'
import type { SettingsHostScope } from '../../settings/host-scope/settings-host-scope'
import { useTranslate } from '@/i18n/use-translate'
import { getIntegrationHostScope } from '../../provider-accounts/provider-account-scope'
import type { JiraConnectDialogHost } from './jira-connect-dialog'
import type { LinearApiKeyDialogHost } from './linear-api-key-dialog'
import {
  linearStatusWithAccess,
  type IntegrationCardConnection
} from './integration-card-connection'
import {
  useHostIntegrationConnection,
  type HostIntegrationAdapter,
  type HostIntegrationConnection
} from './use-host-integration-connection'
import { createHostIntegrationReadBus } from './host-integration-connection-bus'

export type HostLinearConnection = HostIntegrationConnection<
  LinearConnectionStatus,
  string,
  LinearConnectResult,
  string,
  string
>

export type HostJiraConnection = HostIntegrationConnection<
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
  readBus: createHostIntegrationReadBus<LinearConnectionStatus>(),
  notConnected: { connected: false, viewer: null },
  readStatus: linearStatusOfHost,
  connect: linearConnectForTarget,
  test: linearTestConnectionForTarget,
  disconnect: linearDisconnectForTarget,
  afterConnect: (result, status) => (result.ok ? linearStatusWithAccess(status, result) : status),
  // A passing test can re-file the key under another workspace; a key the provider refuses is dropped.
  afterTest: (result, workspaceId, status) =>
    result.ok
      ? linearStatusWithAccess(
          result.workspace && result.workspace.id !== workspaceId
            ? withoutLinearAccountWorkspaces(status, [workspaceId])
            : status,
          result
        )
      : looksLikeAuthError(result.error)
        ? withoutLinearAccountWorkspaces(status, [workspaceId])
        : status,
  afterDisconnect: (workspaceId, status) => withoutLinearAccountWorkspaces(status, [workspaceId]),
  failedResult: (error) => ({ ok: false, error }),
  updateHostToChange: (t, host) =>
    t(
      'components.integrations.linear.updateHostToChange',
      'Update Orca on {{host}} to change its Linear access from here.',
      { host }
    ),
  hostUnreachable: (t, host) =>
    t(
      'components.integrations.linear.hostUnreachable',
      "Couldn't read Linear access from {{host}}. Nothing from this computer is shown in its place.",
      { host }
    )
}

const JIRA_ADAPTER: HostIntegrationAdapter<
  JiraConnectionStatus,
  JiraConnectArgs,
  JiraConnectResult,
  string,
  string | undefined
> = {
  integration: 'jira',
  readBus: createHostIntegrationReadBus<JiraConnectionStatus>(),
  notConnected: { connected: false, viewer: null },
  readStatus: jiraStatusForTarget,
  connect: jiraConnectForTarget,
  test: jiraTestConnectionForTarget,
  disconnect: jiraDisconnectForTarget,
  afterConnect: (_, status) => status,
  // jira.connect returns only a viewer; re-read the host for the stored site entry and protection.
  rereadAfterConnect: (result) => result.ok,
  afterTest: (_, _siteId, status) => status,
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
      'Update Orca on {{host}} to change its Jira access from here.',
      { host }
    ),
  hostUnreachable: (t, host) =>
    t(
      'components.integrations.jira.hostUnreachable',
      "Couldn't read Jira access from {{host}}. Nothing from this computer is shown in its place.",
      { host }
    )
}

/** Linear access on the host the Settings picker names. */
export function useHostLinearConnection(hostScope: SettingsHostScope): HostLinearConnection {
  return useHostIntegrationConnection(hostScope, LINEAR_ADAPTER)
}

/** Jira access on the host the Settings picker names. */
export function useHostJiraConnection(hostScope: SettingsHostScope): HostJiraConnection {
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
  dialogHost: DialogHost,
  scope: ReturnType<typeof getIntegrationHostScope>
): IntegrationCardConnection<Status, TestArg, DisconnectArg, DialogHost> {
  return {
    // A removed host closes its open dialog like a host switch does.
    hostKey: hostScope.available ? host.hostKey : 'unavailable',
    remote: host.remote,
    status: host.status,
    checking: host.checking,
    connected: host.unreachableNote === null && host.status.connected,
    scope,
    followsHostPicker: true,
    unreachableNote: host.unreachableNote,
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
  const t = useTranslate()
  return toPickedCardConnection(
    hostScope,
    host,
    { label: host.hostLabel, remote: host.remote, connect: host.connect },
    getIntegrationHostScope(hostScope.target, host.serverName, t)
  )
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
  const t = useTranslate()
  return toPickedCardConnection(
    hostScope,
    host,
    {
      label: host.hostLabel,
      remote: host.remote,
      supportsScopedTokens: !host.remote || host.status.supportsScopedTokens === true,
      connect: host.connect
    },
    getIntegrationHostScope(hostScope.target, host.serverName, t)
  )
}
