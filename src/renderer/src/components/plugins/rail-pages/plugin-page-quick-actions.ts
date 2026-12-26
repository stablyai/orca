import { Blocks } from 'lucide-react'
import type { CmdJQuickAction } from '@/components/cmd-j/quick-actions'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import {
  collectActivePluginPanels,
  usePluginPanelsStore
} from '@/store/plugins/catalog/plugin-contribution-catalog'
import { useAppStore } from '@/store/index'
import { openPluginPage } from './plugin-page-navigation'

/** Palette rows for plugin pages: the way in when the rail is off or hidden. Read when the palette
 *  builds its plugin commands, which follow the same plugin list. */
export function buildPluginPageQuickActions(t: Translate = translate): CmdJQuickAction[] {
  if (useAppStore.getState().settings?.pluginSystemEnabled !== true) {
    return []
  }
  return collectActivePluginPanels(usePluginPanelsStore.getState().plugins)
    .filter((panel) => panel.page)
    .map((page) => ({
      id: `plugin-page:${page.tabKey}`,
      kind: 'action',
      title: page.title,
      description: t(
        'auto.components.plugins.railPages.paletteDescription',
        '{{value0}} plugin page',
        { value0: page.pluginName }
      ),
      icon: Blocks,
      verbKeywords: [
        page.title,
        page.pluginName,
        t('auto.components.plugins.railPages.paletteKeyword', 'plugin page')
      ],
      isAvailable: () => ({ available: true }),
      run: async () => {
        openPluginPage(page.tabKey)
        return { status: 'ok' }
      }
    }))
}
