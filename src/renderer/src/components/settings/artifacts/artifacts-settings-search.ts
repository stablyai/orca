import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getArtifactsSettingsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.artifacts.allowPublishing',
      'Allow publishing public artifact links'
    ),
    description: translate(
      'auto.components.settings.artifacts.allowPublishingSearchDescription',
      'Allow Orca to publish HTML and Markdown files as public links.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.artifacts.keywordArtifacts', 'artifacts'],
      ['auto.components.settings.artifacts.keywordShare', 'share'],
      ['auto.components.settings.artifacts.keywordPublish', 'publish'],
      ['auto.components.settings.artifacts.keywordPublic', 'public'],
      ['auto.components.settings.artifacts.keywordPermission', 'permission']
    ])
  },
  {
    title: translate('auto.components.settings.artifacts.09f41ce46c', 'Show artifacts button'),
    description: translate(
      'auto.components.settings.artifacts.showButtonDescription',
      'Show the Artifacts shortcut in the sidebar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.artifacts.keywordArtifacts', 'artifacts'],
      ['auto.components.settings.artifacts.keywordShare', 'share'],
      ['auto.components.settings.artifacts.keywordHtml', 'HTML'],
      ['auto.components.settings.artifacts.keywordMarkdown', 'Markdown'],
      ['auto.components.settings.artifacts.keywordUpload', 'upload']
    ])
  }
])
