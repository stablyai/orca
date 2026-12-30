// @protected-copy scope=file
import type { Translate } from '@/i18n/use-translate'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'
import type { PluginBlockNotice } from '#shared/plugins/catalog/plugin-kill-list'

/** Orca holds back this version of a chat app plugin; another one may run. */
export function isChatVersionHeldBack(
  block: PluginBlockNotice | null | undefined,
  plugin: Pick<PluginHostListEntry, 'chatApps'>
): boolean {
  return Boolean(block && (block.unchecked || plugin.chatApps?.length))
}

export function pluginBlockCopy(block: PluginBlockNotice, t: Translate, installed = false): string {
  if (block.team) {
    return t('plugins.blockedByTeam', 'Blocked by your team.')
  }
  if (block.unreachable) {
    return t('plugins.couldNotCheck', 'Couldn’t check this plugin. Try again later.')
  }
  if (block.unchecked) {
    return t(
      'plugins.waitsForCheck',
      'Orca checks each version of a plugin that connects a chat app before it runs. This version still waits for that.'
    )
  }
  return installed
    ? t(
        'auto.components.settings.PluginSettingsRow.killListMessage',
        "Orca's safety list disabled this plugin: {{value0}}",
        { value0: block.reason }
      )
    : t(
        'auto.components.settings.PluginMarketplaceListingRow.blocked',
        "Blocked by Orca's safety list: {{value0}}",
        { value0: block.reason }
      )
}
