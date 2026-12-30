// @protected-copy: the capability lines a person consents to.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { PLUGIN_CAPABILITY_DESCRIPTIONS } from '../../../../../shared/plugins/capabilities/plugin-capabilities'
import { reachablePluginCapabilities } from '../../../../../shared/plugins/capabilities/plugin-capability-reach'
import type { PluginTrust } from '@/store/plugins/installation/plugin-access-profile'

type CapabilityWithScope = {
  kind: string
  scope?: { accounts?: readonly string[]; mail?: 'all' | 'inbox'; calendarIds?: readonly string[] }
}

/** The grants a plugin of this trust can use; approvals never list the rest. */
export function shownPluginCapabilities<T extends { kind: string }>(
  capabilities: readonly T[],
  trust: Pick<PluginTrust, 'worker'> | null
): T[] {
  return trust?.worker
    ? [...capabilities]
    : reachablePluginCapabilities(capabilities, 'sandboxed-ui')
}

/** The exact account, mailbox and calendar boundaries, so a scoped grant never reads as unrestricted. */
export function pluginCapabilityScopeSummary(capability: CapabilityWithScope): string {
  const scope = capability.scope
  if (!scope) {
    return ''
  }
  const parts = [
    ...(scope.accounts?.length ? [`Accounts: ${scope.accounts.join(', ')}`] : []),
    ...(scope.mail ? [`Mail: ${scope.mail === 'inbox' ? 'Inbox only' : 'All mail'}`] : []),
    ...(scope.calendarIds?.length ? [`Calendars: ${scope.calendarIds.join(', ')}`] : [])
  ]
  return parts.join(' · ')
}

export function pluginCapabilityDescription(
  kind: string,
  fallback: string,
  t: Translate = translate
): string {
  switch (kind) {
    case 'workspace:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.workspaceRead',
        'Read workspace names, branches, and terminals'
      )
    case 'agent:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.agentsRead',
        'Get notified when agent status changes'
      )
    case 'terminal:send':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.terminalRun',
        'Run commands in your terminals, including SSH'
      )
    case 'terminal:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.terminalRead',
        'Read the output of your terminals, including SSH'
      )
    case 'workspace:write':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.workspaceWrite',
        'Open your workspaces and files, and run built-in commands'
      )
    case 'agent:launch':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.agentLaunch',
        'Start agents in your workspaces, including SSH'
      )
    case 'notifications:show':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.notificationsShow',
        'Show desktop notifications'
      )
    case 'storage:own':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.storage',
        'Store its own data'
      )
    case 'secrets:own':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.secrets',
        'Store its own encrypted secrets'
      )
    case 'settings:own':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.settingsOwn',
        'Read and change its own settings'
      )
    case 'appearance:write':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.appearanceWrite',
        PLUGIN_CAPABILITY_DESCRIPTIONS['appearance:write']
      )
    case 'workspace:create':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.workspaceCreate',
        PLUGIN_CAPABILITY_DESCRIPTIONS['workspace:create']
      )
    case 'automation:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.automationRead',
        PLUGIN_CAPABILITY_DESCRIPTIONS['automation:read']
      )
    case 'automation:write':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.automationWrite',
        PLUGIN_CAPABILITY_DESCRIPTIONS['automation:write']
      )
    case 'history:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.historyRead',
        PLUGIN_CAPABILITY_DESCRIPTIONS['history:read']
      )
    case 'google:accounts':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.googleAccounts',
        PLUGIN_CAPABILITY_DESCRIPTIONS['google:accounts']
      )
    case 'google:gmail:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.googleGmailRead',
        PLUGIN_CAPABILITY_DESCRIPTIONS['google:gmail:read']
      )
    case 'google:gmail:draft':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.googleGmailDraft',
        PLUGIN_CAPABILITY_DESCRIPTIONS['google:gmail:draft']
      )
    case 'google:calendar:read':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.googleCalendarRead',
        PLUGIN_CAPABILITY_DESCRIPTIONS['google:calendar:read']
      )
    case 'google:calendar:write':
      return t(
        'auto.components.settings.PluginConsentDialog.capability.googleCalendarWrite',
        PLUGIN_CAPABILITY_DESCRIPTIONS['google:calendar:write']
      )
    default:
      return fallback
  }
}
