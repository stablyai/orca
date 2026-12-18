import { GENERAL_SETTING_ANCHORS, generalSetting } from '../general/general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getMarkdownLineNumberSearchDescriptors = createLocalizedCatalog(() => [
  generalSetting(GENERAL_SETTING_ANCHORS.markdownSourceLineNumbers, {
    title: translate('settings.general.markdownSourceLineNumbers.title', 'Source line numbers'),
    description: translate(
      'settings.general.markdownSourceLineNumbers.description',
      'Show the source file line of each block in Markdown preview and the rich editor.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.markdown', 'markdown'),
      ...translateSearchKeyword('settings.general.search.keywords.lineNumbers', 'line numbers'),
      ...translateSearchKeyword('settings.general.search.keywords.gutter', 'gutter'),
      ...translateSearchKeyword('auto.components.settings.general.search.preview', 'preview'),
      ...translateSearchKeyword('auto.components.settings.general.search.markdownRichKw', 'rich'),
      ...translateSearchKeyword('settings.general.search.keywords.source', 'source')
    ]
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.markdownCodeBlockLineNumbers, {
    title: translate(
      'settings.general.markdownCodeBlockLineNumbers.title',
      'Code block line numbers'
    ),
    description: translate(
      'settings.general.markdownCodeBlockLineNumbers.description',
      'Number the lines of code blocks in Markdown preview and the rich editor.'
    ),
    keywords: [
      ...translateSearchKeyword('settings.general.search.keywords.markdown', 'markdown'),
      ...translateSearchKeyword('settings.general.search.keywords.lineNumbers', 'line numbers'),
      ...translateSearchKeyword('settings.general.search.keywords.codeBlock', 'code block', {
        aliases: ['code fence']
      }),
      ...translateSearchKeyword('auto.components.settings.general.search.preview', 'preview'),
      ...translateSearchKeyword('auto.components.settings.general.search.markdownRichKw', 'rich')
    ]
  })
])
