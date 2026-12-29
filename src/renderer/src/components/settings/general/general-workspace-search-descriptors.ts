import { GENERAL_SETTING_ANCHORS, generalSetting } from './general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getAutoCloseSetupTerminalSearchEntry = createLocalizedCatalog(
  () =>
    generalSetting(GENERAL_SETTING_ANCHORS.autoCloseSetupTerminal, {
      title: translate(
        'settings.general.autoCloseSetupTerminal.title',
        'Close Setup tab on success'
      ),
      description: translate(
        'settings.general.autoCloseSetupTerminal.description',
        'Automatically close the Setup terminal tab after a setup script succeeds. Failed or interacted-with tabs stay open.'
      ),
      keywords: searchKeywords([
        ['settings.general.autoCloseSetupTerminal.keywordSetup', 'setup'],
        ['settings.general.autoCloseSetupTerminal.keywordClose', 'close'],
        ['settings.general.autoCloseSetupTerminal.keywordTab', 'tab'],
        ['settings.general.autoCloseSetupTerminal.keywordScript', 'script']
      ])
    }).entry
)
