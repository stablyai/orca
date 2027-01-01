import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getLocalExecutionHostLabel } from '../../../../shared/execution-host/execution-host'
import { translateLocalExecutionHostLabel } from '../../runtime/hosts/display/execution-host-label'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** Which host a provider card belongs to, and how to change it. */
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
  hostName: string | null,
  t: Translate
): string {
  return target.kind === 'environment'
    ? remoteServerScopeLabel(hostName, t)
    : (hostName ?? translateLocalExecutionHostLabel(getLocalExecutionHostLabel()))
}

export function getProviderAccountScope(
  target: RuntimeClientTarget,
  hostName: string | null,
  t: Translate = translate
): ProviderHostScope {
  return {
    label: providerHostScopeLabel(target, hostName, t),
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
