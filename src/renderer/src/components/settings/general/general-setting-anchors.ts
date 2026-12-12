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
  editorWrap: 'general-editor-word-wrap',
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
  reviewNotes: 'general-editor-review-notes'
} as const

// Each General sub-page's first row. A hit on the page's title arrives there, at the top of the page.
export const GENERAL_SUB_PAGE_ENTRY_ANCHORS: readonly (readonly [GeneralSubPage, string])[] = [
  ['folder', GENERAL_SETTING_ANCHORS.folder],
  ['worktrees', GENERAL_SETTING_ANCHORS.worktrees],
  ['open-in', GENERAL_SETTING_ANCHORS.openIn],
  ['editor', GENERAL_SETTING_ANCHORS.formatOnSave]
]

const GENERAL_SUB_PAGE_ENTRY_PREFIX = 'general-page-entry:'
const GENERAL_SUB_PAGE_FIRST_ROW = new Map(GENERAL_SUB_PAGE_ENTRY_ANCHORS)

/**
 * The target of a hit on a sub-page's title. It is not the first row's own id: a title hit opens the page at
 * its top, while an explicit search or deep link to that first row is revealed like any other row.
 */
export function generalSubPageEntryTargetId(page: GeneralSubPage): string {
  return `${GENERAL_SUB_PAGE_ENTRY_PREFIX}${page}`
}

/** The sub-page a title-entry target opens, or null for any other target. */
export function parseGeneralSubPageEntryTargetId(targetId: string): GeneralSubPage | null {
  if (!targetId.startsWith(GENERAL_SUB_PAGE_ENTRY_PREFIX)) {
    return null
  }
  const slug = targetId.slice(GENERAL_SUB_PAGE_ENTRY_PREFIX.length)
  return GENERAL_SUB_PAGE_ENTRY_ANCHORS.find(([page]) => page === slug)?.[0] ?? null
}

/** The first row a title-entry target stands for (its highlight and presence), or null. */
export function resolveGeneralSubPageEntryRowId(targetId: string): string | null {
  const page = parseGeneralSubPageEntryTargetId(targetId)
  return page ? (GENERAL_SUB_PAGE_FIRST_ROW.get(page) ?? null) : null
}

export const GENERAL_SETTING_OWNERS: Readonly<Record<string, GeneralSubPage | null>> = {
  [GENERAL_SETTING_ANCHORS.folder]: 'folder',
  [GENERAL_SETTING_ANCHORS.nesting]: 'folder',
  [GENERAL_SETTING_ANCHORS.worktrees]: 'worktrees',
  [GENERAL_SETTING_ANCHORS.defaultWorktreeHost]: null,
  [GENERAL_SETTING_ANCHORS.openIn]: 'open-in',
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
  [GENERAL_SETTING_ANCHORS.editorWrap]: 'editor',
  [GENERAL_SETTING_ANCHORS.editorKeybindings]: 'editor',
  [GENERAL_SETTING_ANCHORS.minimap]: 'editor',
  [GENERAL_SETTING_ANCHORS.jsonSchemas]: 'editor',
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
  'general-editor-settings': 'editor'
}

export type GeneralSearchDescriptor = {
  sectionId: string
  page: GeneralSubPage | null
  entry: SettingsSearchEntry
}

export function generalSetting(
  sectionId: string,
  entry: SettingsSearchEntry
): GeneralSearchDescriptor {
  return { sectionId, page: GENERAL_SETTING_OWNERS[sectionId] ?? null, entry }
}
