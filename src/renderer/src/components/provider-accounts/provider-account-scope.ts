import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getLocalExecutionHostLabel } from '../../../../shared/execution-host/execution-host'
import { translateLocalExecutionHostLabel } from '../../runtime/hosts/display/execution-host-label'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Which host a provider card or budget belongs to, and how to change it. */
export type ProviderHostScope = {
  label: string
  description: string
}

/** Unloaded or removed servers get a bare label: the environment ID is a UUID, not a name. */
function remoteServerScopeLabel(serverName: string | null, t: Translate): string {
  const name = serverName?.trim()
  return name
    ? t('auto.components.settings.providerAccountScope.remoteServer', 'Remote server: {{value0}}', {
        value0: name
      })
    : t('auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed', 'Remote server')
}

function providerHostScopeLabel(
  target: RuntimeClientTarget,
  serverName: string | null,
  t: Translate
): string {
  return target.kind === 'environment'
    ? remoteServerScopeLabel(serverName, t)
    : translateLocalExecutionHostLabel(getLocalExecutionHostLabel())
}

/** Accounts-pane scope while a remote server owns the roster (#8186). */
export function getRemoteAccountsPaneScope(
  serverName: string | null,
  t: Translate = translate
): ProviderHostScope {
  return {
    label: remoteServerScopeLabel(serverName, t),
    description: t(
      'auto.components.settings.AccountsPane.remoteScopeLocalAccountsKeptHostPicker',
      'Accounts managed on this desktop are unchanged. Choose this computer in the Host menu at the top of Settings to view them.'
    )
  }
}

export function getProviderAccountScope(
  target: RuntimeClientTarget,
  serverName: string | null,
  t: Translate = translate
): ProviderHostScope {
  return {
    label: providerHostScopeLabel(target, serverName, t),
    description:
      target.kind === 'environment'
        ? t(
            'auto.components.settings.providerAccountScope.remoteServerCredentialsDefaultHost',
            'Credentials and account checks for this provider are owned by this remote server. To use another host, change the default host in Settings > Remote Orca Servers.'
          )
        : t(
            'auto.components.settings.providerAccountScope.localCredentialsDefaultHost',
            'Credentials and account checks for this provider are owned by this desktop client. To use a server, change the default host in Settings > Remote Orca Servers.'
          )
  }
}

/** An Integrations card under the Settings Host menu: the picked host owns the account. */
export function getIntegrationHostScope(
  target: RuntimeClientTarget,
  serverName: string | null,
  t: Translate = translate
): ProviderHostScope {
  return {
    label: providerHostScopeLabel(target, serverName, t),
    description:
      target.kind === 'environment'
        ? t(
            'auto.components.settings.providerAccountScope.remoteServerIntegration',
            'This account is saved on this remote server, and changes here are made there. Choose another host in the Host menu at the top of Settings.'
          )
        : t(
            'auto.components.settings.providerAccountScope.localIntegration',
            'This account is saved on this desktop client. Choose a server in the Host menu at the top of Settings to see its account.'
          )
  }
}

export function getProviderRateLimitScope(
  target: RuntimeClientTarget,
  serverName: string | null,
  providerLabel: string,
  t: Translate = translate
): ProviderHostScope {
  return {
    label: providerHostScopeLabel(target, serverName, t),
    description:
      target.kind === 'environment'
        ? t(
            'auto.components.settings.providerAccountScope.remoteServerRateLimit',
            '{{value0}} API budget is fetched from the CLI on this remote server. Choose another host in the Host menu at the top of Settings to see its budget.',
            { value0: providerLabel }
          )
        : t(
            'auto.components.settings.providerAccountScope.localRateLimit',
            '{{value0}} API budget is fetched from the CLI on this desktop client. Choose a server in the Host menu at the top of Settings to see its budget.',
            { value0: providerLabel }
          )
  }
}
