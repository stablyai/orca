// @protected-copy: consent warnings and access summaries.
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { PluginTrust } from './plugin-access-profile'

/** Plain words for the chip: the broadest thing it may do. */
export function pluginTrustLabel(trust: PluginTrust, t: Translate = translate): string {
  if (trust.worker) {
    return t('auto.components.settings.pluginConsentCopy.fullAccess', 'Full access')
  }
  if (trust.declarative) {
    if (trust.serversOnly) {
      return t('auto.components.settings.pluginConsentCopy.addsMcpServers', 'Adds MCP servers')
    }
    if (trust.linksOnly) {
      return t('auto.components.settings.pluginConsentCopy.routesLinks', 'Routes links')
    }
    return trust.recipesOnly
      ? t('auto.components.settings.pluginConsentCopy.addsVmRecipes', 'Adds VM recipes')
      : t('auto.components.settings.pluginConsentCopy.addsCommands', 'Adds commands')
  }
  if (trust.panel) {
    return trust.editor
      ? t('auto.components.settings.pluginConsentCopy.opensAndEditsFiles', 'Opens and edits files')
      : trust.sidebarPanel
        ? t('auto.components.settings.pluginConsentCopy.addsPanel', 'Adds a panel')
        : t('auto.components.settings.pluginConsentCopy.runsPluginCode', 'Runs plugin code')
  }
  return t('auto.components.settings.pluginConsentCopy.contentOnly', 'Content only')
}

/** What connecting a chat app means, in the install question and in an update that adds one. */
export function pluginChatAppWarning(t: Translate = translate): string {
  return t(
    'auto.components.settings.PluginConsentDialog.chatAppWarning',
    'Can read and write in your chat app as you, and give your bots orders and approvals in your name'
  )
}

/** Every warning that applies. Panels and editors are the publisher's code, not a sandbox. */
export function pluginTrustWarnings(trust: PluginTrust, t: Translate = translate): string[] {
  const warnings: string[] = []
  if (trust.worker) {
    warnings.push(
      t(
        'auto.components.settings.PluginConsentDialog.fullAccessWarning',
        'Full access: runs as a normal program and can read your files, use your saved logins and SSH keys, use the network, run other programs and control Orca, including your terminals and agents.'
      )
    )
  }
  if (trust.chatApp) {
    warnings.push(pluginChatAppWarning(t))
  }
  if (trust.declarative) {
    warnings.push(
      trust.serversOnly
        ? t(
            'auto.components.settings.PluginConsentDialog.mcpServersWarning',
            'Gives your agents its MCP servers, which can start programs and act for them'
          )
        : trust.linksOnly
          ? t(
              'auto.components.settings.PluginConsentDialog.linkRoutesWarning',
              'Chooses which browser opens links to the sites it lists'
            )
          : t(
              'auto.components.settings.PluginConsentDialog.instructionalWarning',
              'Its commands can act for you or your agents'
            )
    )
  }
  if (trust.panel && !trust.worker) {
    warnings.push(
      t(
        'auto.components.settings.PluginConsentDialog.uiWarning',
        "Runs the publisher's code inside Orca to draw its view. Orca shows what it can access and asks before enabling it."
      )
    )
  }
  if (warnings.length === 0) {
    warnings.push(
      t(
        'auto.components.settings.PluginConsentDialog.declarativeWarning',
        'Content only. No code runs.'
      )
    )
  }
  return warnings
}

export type LinkRouteDestination = 'orca-browser' | 'system-browser'

/** Same destination vocabulary as the Link Routing setting (browser-link-routing-copy.ts). */
export function linkRouteDestinationLabel(
  destination: LinkRouteDestination,
  t: Translate = translate
): string {
  return destination === 'orca-browser'
    ? t(
        'auto.components.settings.PluginLinkRouteConsentPreview.orcaBrowser',
        "Opens in Orca's built-in browser"
      )
    : t(
        'auto.components.settings.PluginLinkRouteConsentPreview.systemBrowser',
        'Opens in your system browser'
      )
}
