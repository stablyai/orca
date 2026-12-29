import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const QUICK_COMMANDS_SETTINGS_TARGET_ID = 'quick-commands-list'

export const getQuickCommandsPaneSearchEntries = createLocalizedCatalog(() => [
  {
    targetSectionId: QUICK_COMMANDS_SETTINGS_TARGET_ID,
    title: translate('auto.components.settings.quick.commands.search.915776ccfa', 'Quick commands'),
    description: translate(
      'auto.components.settings.quick.commands.search.d691c4e8d8',
      'Run saved commands in any terminal. Make them global or specific to a project.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.quick.commands.search.236d4cfac8', 'quick'],
      ['auto.components.settings.quick.commands.search.fecb031823', 'command'],
      ['auto.components.settings.quick.commands.search.cfffa6cdb6', 'commands'],
      ['auto.components.settings.quick.commands.search.0073cf8ce9', 'terminal'],
      ['auto.components.settings.quick.commands.search.d07d130849', 'shortcut'],
      ['auto.components.settings.quick.commands.search.a26ecdb77b', 'snippet'],
      ['auto.components.settings.quick.commands.search.8bf43c2dad', 'global'],
      ['auto.components.settings.quick.commands.search.f58b92a48f', 'project'],
      ['auto.components.settings.quick.commands.search.89d2a9ad9f', 'repo'],
      ['auto.components.settings.quick.commands.search.1c5bdcd0f2', 'repository'],
      ['auto.components.settings.quick.commands.search.2d8aff42be', 'run'],
      ['auto.components.settings.quick.commands.search.0b78c4a165', 'launch'],
      ['auto.components.settings.quick.commands.search.b949a7c0a0', 'pnpm'],
      ['auto.components.settings.quick.commands.search.b86c727100', 'npm'],
      ['auto.components.settings.quick.commands.search.3c316e6ef8', 'yarn']
    ])
  }
])
