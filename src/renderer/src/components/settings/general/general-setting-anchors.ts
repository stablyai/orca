import type { SettingsSearchEntry } from '../search/settings-search'
import type { GeneralSubPage } from './general-sub-pages'

export const GENERAL_SETTING_ANCHORS = {
  folder: 'general-workspace-folder',
  nesting: 'general-workspace-nesting',
  worktrees: 'general-global-worktree-visibility',
  defaultWorktreeHost: 'general-default-worktree-host',
  openIn: 'general-open-in-apps',
  cliSkill: 'general-cli-skill',
  autoSave: 'general-auto-save',
  autoSaveDelay: 'general-editor-auto-save-delay',
  formatOnSave: 'general-editor-format-on-save',
  finalNewline: 'general-editor-final-newline',
  endOfLine: 'general-editor-end-of-line',
  fontFamily: 'general-editor-font-family',
  fontSize: 'general-editor-font-size',
  fontWeight: 'general-editor-font-weight',
  lineHeight: 'general-editor-line-height',
  ligatures: 'general-editor-ligatures',
  fontSmoothing: 'general-editor-font-smoothing',
  ambiguousCharacters: 'general-editor-ambiguous-characters',
  editorWrap: 'general-editor-word-wrap',
  bracketColors: 'general-editor-bracket-colors',
  indentGuides: 'general-editor-indent-guides',
  bracketGuides: 'general-editor-bracket-guides',
  horizontalBracketGuides: 'general-editor-horizontal-bracket-guides',
  activeBracketPair: 'general-editor-active-bracket-pair',
  rulers: 'general-editor-rulers',
  editorKeybindings: 'general-editor-keybindings',
  minimap: 'general-editor-minimap',
  jsonSchemas: 'general-editor-json-schemas',
  inlineBlame: 'general-editor-inline-blame',
  diffView: 'general-editor-diff-view',
  diffGuessFileEncoding: 'general-editor-diff-guess-file-encoding',
  diffFileEncoding: 'general-editor-diff-file-encoding',
  diffWhitespace: 'general-editor-diff-whitespace',
  collapseUnchanged: 'general-editor-collapse-unchanged',
  diffWrap: 'general-editor-diff-wrap',
  diffTree: 'general-editor-diff-tree',
  markdownView: 'general-editor-markdown-view',
  spellcheck: 'general-editor-spellcheck',
  reviewNotes: 'general-editor-review-notes',
  settingsFile: 'general-settings-file'
} as const

// A search result for a General sub-page opens that page at this row.
export const GENERAL_SUB_PAGE_ENTRY_ANCHORS: readonly (readonly [GeneralSubPage, string])[] = [
  ['folder', GENERAL_SETTING_ANCHORS.folder],
  ['worktrees', GENERAL_SETTING_ANCHORS.worktrees],
  ['open-in', GENERAL_SETTING_ANCHORS.openIn],
  ['editor', GENERAL_SETTING_ANCHORS.autoSaveDelay]
]

type GeneralSettingAnchor = (typeof GENERAL_SETTING_ANCHORS)[keyof typeof GENERAL_SETTING_ANCHORS]

const GENERAL_SETTING_OWNER_MAP = {
  [GENERAL_SETTING_ANCHORS.folder]: 'folder',
  [GENERAL_SETTING_ANCHORS.nesting]: 'folder',
  [GENERAL_SETTING_ANCHORS.worktrees]: 'worktrees',
  [GENERAL_SETTING_ANCHORS.defaultWorktreeHost]: null,
  [GENERAL_SETTING_ANCHORS.openIn]: 'open-in',
  [GENERAL_SETTING_ANCHORS.cliSkill]: null,
  [GENERAL_SETTING_ANCHORS.autoSave]: null,
  [GENERAL_SETTING_ANCHORS.autoSaveDelay]: 'editor',
  [GENERAL_SETTING_ANCHORS.formatOnSave]: 'editor',
  [GENERAL_SETTING_ANCHORS.finalNewline]: 'editor',
  [GENERAL_SETTING_ANCHORS.endOfLine]: 'editor',
  [GENERAL_SETTING_ANCHORS.fontFamily]: 'editor',
  [GENERAL_SETTING_ANCHORS.fontSize]: 'editor',
  [GENERAL_SETTING_ANCHORS.fontWeight]: 'editor',
  [GENERAL_SETTING_ANCHORS.lineHeight]: 'editor',
  [GENERAL_SETTING_ANCHORS.ligatures]: 'editor',
  [GENERAL_SETTING_ANCHORS.fontSmoothing]: 'editor',
  [GENERAL_SETTING_ANCHORS.ambiguousCharacters]: 'editor',
  [GENERAL_SETTING_ANCHORS.editorWrap]: 'editor',
  [GENERAL_SETTING_ANCHORS.bracketColors]: 'editor',
  [GENERAL_SETTING_ANCHORS.indentGuides]: 'editor',
  [GENERAL_SETTING_ANCHORS.bracketGuides]: 'editor',
  [GENERAL_SETTING_ANCHORS.horizontalBracketGuides]: 'editor',
  [GENERAL_SETTING_ANCHORS.activeBracketPair]: 'editor',
  [GENERAL_SETTING_ANCHORS.rulers]: 'editor',
  [GENERAL_SETTING_ANCHORS.editorKeybindings]: 'editor',
  [GENERAL_SETTING_ANCHORS.minimap]: 'editor',
  [GENERAL_SETTING_ANCHORS.jsonSchemas]: 'editor',
  [GENERAL_SETTING_ANCHORS.inlineBlame]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffView]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffGuessFileEncoding]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffFileEncoding]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffWhitespace]: 'editor',
  [GENERAL_SETTING_ANCHORS.collapseUnchanged]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffWrap]: 'editor',
  [GENERAL_SETTING_ANCHORS.diffTree]: 'editor',
  [GENERAL_SETTING_ANCHORS.markdownView]: 'editor',
  [GENERAL_SETTING_ANCHORS.spellcheck]: 'editor',
  [GENERAL_SETTING_ANCHORS.reviewNotes]: 'editor',
  [GENERAL_SETTING_ANCHORS.settingsFile]: null,
  'general-editor-settings': 'editor'
} satisfies Record<GeneralSettingAnchor | 'general-editor-settings', GeneralSubPage | null>

export const GENERAL_SETTING_OWNERS: Readonly<Record<string, GeneralSubPage | null>> =
  GENERAL_SETTING_OWNER_MAP

export type GeneralSearchDescriptor = {
  sectionId: string
  page: GeneralSubPage | null
  entry: SettingsSearchEntry
}

export function generalSetting(
  sectionId: string,
  entry: SettingsSearchEntry
): GeneralSearchDescriptor {
  return {
    sectionId,
    page: GENERAL_SETTING_OWNERS[sectionId] ?? null,
    entry: entry.targetSectionId ? entry : { ...entry, targetSectionId: sectionId }
  }
}
