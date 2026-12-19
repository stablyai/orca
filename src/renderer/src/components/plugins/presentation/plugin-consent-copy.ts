// @protected-copy: consent warnings and access summaries.
import { getIntlLocaleForCopy, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { PluginTrust } from './plugin-access-profile'

export function formatFileTypeList(fileTypes: readonly string[]): string {
  // Plugin language packs cannot translate protected copy.
  const intlLocale = getIntlLocaleForCopy(
    'auto.components.settings.PluginInstallConsent.editsFileTypes'
  )
  try {
    return new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(fileTypes)
  } catch {
    return fileTypes.join(', ')
  }
}

export function pluginChatBlockAccess(
  blocks: readonly { language: string }[] | undefined,
  t: Translate
): string | null {
  if (!blocks?.length) {
    return null
  }
  return t(
    'plugins.chatBlockAccess',
    'Previews {{languages}} code blocks in new and past assistant replies across projects. Each preview runs locally and receives only the matching block, its language and the theme.',
    { languages: blocks.map((block) => block.language).join(', ') }
  )
}

/** Plain words for the chip: the broadest thing it may do. */
export function pluginTrustLabel(trust: PluginTrust, t: Translate = translate): string {
  if (trust.worker) {
    return t('auto.components.settings.pluginConsentCopy.fullAccess', 'Full access')
  }
  if (trust.declarative) {
    if (trust.serversOnly) {
      return t('auto.components.settings.pluginConsentCopy.addsMcpServers', 'Adds MCP servers')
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
  if (trust.declarative) {
    warnings.push(
      trust.serversOnly
        ? t(
            'auto.components.settings.PluginConsentDialog.mcpServersWarning',
            'Gives your agents its MCP servers, which can start programs and act for them'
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
