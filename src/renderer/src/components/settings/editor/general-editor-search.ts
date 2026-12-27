import { getAmbiguousCharactersSearchEntry } from './EditorAmbiguousCharactersSetting'
import { getAutoSaveSearchEntry } from './GeneralAutoSaveSetting'
import { GENERAL_SETTING_ANCHORS, generalSetting } from '../general/general-setting-anchors'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { getVisibleEditorTypographySearchDescriptors } from './editor-typography-search'
import { getFormatOnSaveSearchEntry } from './EditorFormatOnSaveSetting'
import { getInsertFinalNewlineSearchEntry } from './EditorInsertFinalNewlineSetting'
import { getEndOfLineSearchEntry } from './EditorEndOfLineSetting'
import { getEditorKeybindingsSearchEntry } from './EditorKeybindingsSetting'
import { getJsonSchemasSearchEntry } from './EditorJsonSchemasSetting'
import { getDiffEncodingSearchEntries } from './DiffFileEncodingSettings'

export const getKeepSentReviewNotesEntry = createLocalizedCatalog(() => ({
  title: translate('settings.keepSentReviewNotes', 'Keep sent review notes'),
  description: translate(
    'settings.keepSentReviewNotesDescription',
    'Keep Markdown and diff notes after sending. Edit a sent note to include it in the next batch.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.general.search.4dd5684836', 'review'],
    ['auto.components.settings.general.search.1ff67ba40c', 'notes'],
    ['auto.components.settings.general.search.22572e99c1', 'annotations'],
    ['auto.components.settings.general.search.baa263d6d8', 'agents']
  ])
}))

export const getGeneralEditorSearchDescriptors = createLocalizedCatalog(() => [
  generalSetting(GENERAL_SETTING_ANCHORS.formatOnSave, getFormatOnSaveSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.finalNewline, getInsertFinalNewlineSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.endOfLine, getEndOfLineSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.autoSave, getAutoSaveSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.autoSaveDelay, {
    title: translate('auto.components.settings.general.search.d9168badd2', 'Auto save delay'),
    description: translate(
      'auto.components.settings.general.search.8ea61ad55c',
      'How long Orca waits after your last edit before saving automatically.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.86f54575c7', 'autosave'],
      ['auto.components.settings.general.search.146728ac2c', 'delay'],
      ['auto.components.settings.general.search.b2799ba622', 'milliseconds']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.fontFamily, {
    title: translate('auto.components.settings.general.search.66395fb7ff', 'Editor font family'),
    description: translate(
      'auto.components.settings.general.search.editorFontFamilyDesc',
      'Applies to editors, diffs and Markdown code. Leave blank to use the terminal font.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.e1ee631696', 'editor'],
      ['auto.components.settings.general.search.editorFontKw', 'font', { aliases: ['cjk'] }],
      ['auto.components.settings.appearance.search.8b36fb3f64', 'typography'],
      ['settings.editor.search.family', 'family'],
      ['auto.components.settings.general.search.3ca5ab78a5', 'code']
    ])
  }),
  ...getVisibleEditorTypographySearchDescriptors(),
  generalSetting(GENERAL_SETTING_ANCHORS.editorKeybindings, getEditorKeybindingsSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.ambiguousCharacters, getAmbiguousCharactersSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.editorWrap, {
    title: translate(
      'auto.components.settings.general.search.e2947b3723',
      'Wrap lines in the editor'
    ),
    description: translate(
      'auto.components.settings.general.search.005be5c699',
      'Wrap long lines in file editors instead of requiring horizontal scrolling.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.e1ee631696', 'editor'],
      ['auto.components.settings.general.search.3ca5ab78a5', 'code'],
      ['settings.general.search.keywords.word_wrap', 'word wrap'],
      ['settings.general.search.keywords.wrap', 'wrap'],
      ['settings.editor.search.horizontalScroll', 'horizontal scroll'],
      ['settings.general.search.keywords.long_lines', 'long lines']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.collapseUnchanged, {
    title: translate(
      'auto.components.settings.general.search.aa367d753d',
      'Collapse unchanged lines'
    ),
    description: translate(
      'auto.components.settings.general.search.collapseUnchangedDesc',
      'Show changes with surrounding lines. Expand hidden lines as needed. View All Changes always collapses unchanged lines.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.3b5733573e', 'diff'],
      ['auto.components.settings.general.search.collapseUnchangedKw', 'collapse'],
      ['auto.components.settings.general.search.hideUnchangedKw', 'hide unchanged'],
      ['auto.components.settings.general.search.foldKw', 'fold']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.diffFileEncoding, getDiffEncodingSearchEntries().selected),
  generalSetting(
    GENERAL_SETTING_ANCHORS.diffGuessFileEncoding,
    getDiffEncodingSearchEntries().guess
  ),
  generalSetting(GENERAL_SETTING_ANCHORS.diffView, {
    title: translate('auto.components.settings.general.search.aa1c06eb2c', 'Default diff view'),
    description: translate(
      'auto.components.settings.general.search.ecb9415c80',
      'Preferred presentation format for showing git diffs by default.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.3b5733573e', 'diff'],
      ['auto.components.settings.general.search.2b463f0bf9', 'view'],
      ['auto.components.settings.general.search.0a5fa65926', 'inline'],
      ['auto.components.settings.general.search.233f7e2f37', 'side-by-side'],
      ['auto.components.settings.general.search.be24c7cd67', 'split']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.diffTree, {
    title: translate(
      'auto.components.settings.general.search.b8e1e1ac68',
      'Default diff file tree'
    ),
    description: translate(
      'auto.components.settings.general.search.dec71988f0',
      'Show or hide the file tree when opening combined diff views.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.3b5733573e', 'diff'],
      ['auto.components.settings.general.search.2f42852568', 'tree'],
      ['auto.components.settings.general.search.0a02059549', 'file tree'],
      ['auto.components.settings.general.search.973ed6bfbf', 'combined diff'],
      ['auto.components.settings.general.search.19baae651b', 'sidebar']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.minimap, {
    title: translate('auto.components.settings.general.search.6f584fcb48', 'Minimap'),
    description: translate(
      'auto.components.settings.general.search.716a4dfb1f',
      'Show the minimap overview when editing a file.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.9c72990db8', 'minimap'],
      ['auto.components.settings.general.search.e3919429c0', 'overview'],
      ['auto.components.settings.general.search.3ca5ab78a5', 'code'],
      ['auto.components.settings.general.search.a0014961ae', 'scroll']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.jsonSchemas, getJsonSchemasSearchEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.inlineBlame, {
    title: translate('settings.general.inlineBlameTitle', 'Inline Git blame'),
    description: translate(
      'settings.general.inlineBlameDescription',
      'Show who last changed the cursor line, and when, at the end of the line.'
    ),
    keywords: searchKeywords([
      ['settings.general.inlineBlameKeywordBlame', 'blame'],
      ['settings.general.inlineBlameKeywordGit', 'git'],
      ['settings.general.inlineBlameKeywordAuthor', 'author'],
      ['settings.general.inlineBlameKeywordAnnotation', 'annotation']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.markdownView, {
    title: translate('auto.components.settings.general.search.0f9304f821', 'Default Markdown view'),
    description: translate(
      'auto.components.settings.general.search.markdownDefaultViewDesc',
      'Right-click a Markdown tab’s view switcher to change its opening view.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.d05f629d2c', 'markdown'],
      ['auto.components.settings.browser.search.5448f4097b', 'default'],
      ['auto.components.settings.general.search.2b463f0bf9', 'view'],
      ['auto.components.settings.general.search.markdownSourceKw', 'source'],
      ['auto.components.settings.general.search.markdownRichKw', 'rich'],
      ['auto.components.settings.general.search.e1ee631696', 'editor'],
      ['auto.components.editor.IpynbViewer.3e4cbf15ea', 'Raw']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.spellcheck, {
    title: translate(
      'auto.components.settings.general.search.8ad175042b',
      'Rich Markdown spellcheck'
    ),
    description: translate(
      'auto.components.settings.general.search.4497e2e2bb',
      'Show spelling errors and suggestions in the rich editor.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.f96cdaf37d', 'spellcheck'],
      ['auto.components.settings.general.search.a51d23f4a1', 'spell check'],
      ['auto.components.settings.general.search.641358460a', 'spelling'],
      ['auto.components.settings.general.search.d05f629d2c', 'markdown'],
      ['auto.components.settings.general.search.d755962089', 'red underline']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.keepSentReviewNotes, getKeepSentReviewNotesEntry()),
  generalSetting(GENERAL_SETTING_ANCHORS.reviewNotes, {
    title: translate('auto.components.settings.general.search.728a309ce1', 'Markdown review notes'),
    description: translate(
      'auto.components.settings.general.search.694613d47f',
      'Show local markdown review note controls in rich editor mode.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.d05f629d2c', 'markdown'],
      ['auto.components.settings.general.search.4dd5684836', 'review'],
      ['auto.components.settings.general.search.1ff67ba40c', 'notes'],
      ['auto.components.settings.general.search.22572e99c1', 'annotations'],
      ['auto.components.settings.general.search.baa263d6d8', 'agents']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.diffWhitespace, {
    title: translate(
      'auto.components.settings.GeneralEditorSettingsSection.0971ef5c63',
      'Show whitespace in diffs'
    ),
    description: translate(
      'auto.components.settings.GeneralEditorSettingsSection.94a479cef3',
      'Show leading and trailing whitespace differences in diffs.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.diff', 'diff'],
      ['settings.general.search.keywords.whitespace', 'whitespace'],
      ['settings.general.search.keywords.spaces', 'spaces'],
      ['settings.general.search.keywords.tab_characters', 'tab characters', { aliases: ['tabs'] }],
      ['settings.general.search.keywords.trim', 'trim'],
      ['settings.general.search.keywords.indentation', 'indentation']
    ])
  }),
  generalSetting(GENERAL_SETTING_ANCHORS.diffWrap, {
    title: translate(
      'auto.components.settings.GeneralEditorSettingsSection.6f33c2a32f',
      'Wrap lines in diffs'
    ),
    description: translate(
      'auto.components.settings.GeneralEditorSettingsSection.4aa4d9fb73',
      'Wrap long lines in diff editors instead of requiring horizontal scrolling.'
    ),
    keywords: searchKeywords([
      ['settings.general.search.keywords.diff', 'diff'],
      ['settings.general.search.keywords.word_wrap', 'word wrap'],
      ['settings.general.search.keywords.wrap', 'wrap'],
      ['settings.general.search.keywords.markdown', 'markdown'],
      ['settings.general.search.keywords.long_lines', 'long lines']
    ])
  })
])

export const getGeneralEditorSearchEntries = createLocalizedCatalog(() =>
  getGeneralEditorSearchDescriptors().map(({ entry }) => entry)
)

const getGeneralEditorSearchKeywordsByAnchor = createLocalizedCatalog(
  () =>
    new Map(
      getGeneralEditorSearchDescriptors().map(({ sectionId, entry }) => [sectionId, entry.keywords])
    )
)

export function getGeneralEditorSettingKeywords(sectionId: string): string[] | undefined {
  return getGeneralEditorSearchKeywordsByAnchor().get(sectionId)
}
