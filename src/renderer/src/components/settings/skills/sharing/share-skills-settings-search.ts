import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'

export const getShareSkillsSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.shareSkills.linkTitle', 'Unlisted skill links'),
    description: translate(
      'auto.components.settings.shareSkills.searchDescription',
      'Share your skills with an unlisted link. Anyone who has it can install them.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.shareSkills.keywordSkills', 'skills'],
      ['auto.components.settings.shareSkills.keywordShare', 'share'],
      ['auto.components.settings.shareSkills.keywordBundle', 'bundle'],
      ['auto.components.settings.shareSkills.keywordLink', 'link'],
      ['auto.components.settings.shareSkills.keywordUnlisted', 'unlisted'],
      ['auto.components.settings.shareSkills.keywordRevoke', 'revoke']
    ])
  },
  {
    title: translate(
      'auto.components.settings.shareSkills.allowAgentPublishing',
      'Allow agents and the Orca CLI to publish skill links'
    )
  }
])

/** Orca Web hides this row. */
export const getSkillsButtonSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.shareSkills.showButton', 'Show Skills button'),
    description: translate(
      'auto.components.settings.shareSkills.showButtonDescription',
      'Show the Skills shortcut in the sidebar.'
    )
  }
])
