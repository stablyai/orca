import { useMemo } from 'react'
import type { editor } from 'monaco-editor'
import { monacoTypographyOptions } from '@/lib/editor/appearance/editor-typography'
import type { EditorTypography } from '../../../../../../shared/editor/editor-typography'
import { PLUGIN_SYNTAX_EDITOR_OPTIONS } from '@/lib/monaco-languages/plugin-syntax-editor-options'
import { monacoFindOptions } from '../../monaco/monaco-find-options'
import { buildEditorUnicodeHighlightOptions } from '../../monaco/editor-unicode-highlight-options'
import { diffEditorScrollbarOptions } from './diff-editor-scrollbar-options'
import { buildDiffEditorWhitespaceOptions } from './diff-editor-whitespace-options'
import { buildDiffEditorWordWrapOptions } from './diff-editor-word-wrap-options'
import { buildDiffEditorHideUnchangedOptions } from './diff-editor-hide-unchanged-options'

/** The single-file diff editor's Monaco options. */
export function useDiffViewerEditorOptions({
  language,
  editable,
  readOnlyMessage,
  sideBySide,
  diffTypography,
  diffWordWrap,
  diffShowWhitespace,
  diffCollapseUnchangedRegions
}: {
  language: string
  editable: boolean | undefined
  readOnlyMessage: string | undefined
  sideBySide: boolean
  diffTypography: EditorTypography
  diffWordWrap: boolean | undefined
  diffShowWhitespace: boolean | undefined
  diffCollapseUnchangedRegions: boolean | undefined
}): editor.IDiffEditorConstructionOptions {
  // Why: @monaco-editor/react calls updateOptions whenever this object's identity changes.
  return useMemo<editor.IDiffEditorConstructionOptions>(
    () => ({
      dropIntoEditor: { enabled: false },
      readOnly: !editable,
      ...(readOnlyMessage ? { readOnlyMessage: { value: readOnlyMessage } } : {}),
      originalEditable: false,
      renderSideBySide: sideBySide,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      ...PLUGIN_SYNTAX_EDITOR_OPTIONS,
      ...monacoTypographyOptions(diffTypography),
      lineNumbers: 'on',
      ...buildDiffEditorWordWrapOptions(diffWordWrap),
      ...buildDiffEditorWhitespaceOptions(diffShowWhitespace),
      ...buildDiffEditorHideUnchangedOptions(diffCollapseUnchangedRegions),
      automaticLayout: true,
      renderOverviewRuler: true,
      scrollbar: diffEditorScrollbarOptions,
      padding: { top: 0 },
      find: monacoFindOptions,
      unicodeHighlight: buildEditorUnicodeHighlightOptions(language)
    }),
    [
      language,
      editable,
      readOnlyMessage,
      sideBySide,
      diffTypography,
      diffWordWrap,
      diffShowWhitespace,
      diffCollapseUnchangedRegions
    ]
  )
}
