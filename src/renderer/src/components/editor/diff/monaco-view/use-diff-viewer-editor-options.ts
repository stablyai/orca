import { useMemo } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { monacoTypographyOptions } from '@/lib/editor/appearance/editor-typography'
import { useEditorTypography } from '@/lib/editor/appearance/use-editor-typography'
import { PLUGIN_SYNTAX_EDITOR_OPTIONS } from '@/lib/monaco-languages/plugin-syntax-editor-options'
import { diffEditorScrollbarOptions } from './diff-editor-scrollbar-options'
import { buildDiffEditorWhitespaceOptions } from './diff-editor-whitespace-options'
import { buildDiffEditorWordWrapOptions } from './diff-editor-word-wrap-options'
import { buildDiffEditorHideUnchangedOptions } from './diff-editor-hide-unchanged-options'
import { MONACO_BASE_OPTIONS } from '@/components/editor/monaco/monaco-base-options'
import { monacoFindOptions } from '../../monaco/monaco-find-options'
import { MONACO_TOP_PADDING } from '../../monaco/monaco-surface-insets'
import { useEditorUnicodeHighlightOptions } from '../../monaco/editor-unicode-highlight-options'

/** DiffViewer's DiffEditor options, from its props and the diff settings. */
export function useDiffViewerEditorOptions(
  language: string,
  editable: boolean | undefined,
  sideBySide: boolean,
  diffWordWrap: boolean | undefined,
  glyphMargin: boolean
): editor.IDiffEditorConstructionOptions {
  const diffShowWhitespace = useAppStoreKey('settings', (settings) => settings?.diffShowWhitespace)
  const diffCollapseUnchangedRegions = useAppStoreKey(
    'settings',
    (settings) => settings?.diffCollapseUnchangedRegions
  )
  const unicodeHighlight = useEditorUnicodeHighlightOptions(language)
  const diffTypography = useEditorTypography('diff')
  // Why: @monaco-editor/react calls updateOptions whenever this object's identity changes.
  return useMemo<editor.IDiffEditorConstructionOptions>(
    () => ({
      ...MONACO_BASE_OPTIONS,
      readOnly: !editable,
      originalEditable: false,
      renderSideBySide: sideBySide,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      ...PLUGIN_SYNTAX_EDITOR_OPTIONS,
      ...monacoTypographyOptions(diffTypography),
      lineNumbers: 'on',
      glyphMargin,
      ...buildDiffEditorWordWrapOptions(diffWordWrap),
      ...buildDiffEditorWhitespaceOptions(diffShowWhitespace),
      ...buildDiffEditorHideUnchangedOptions(diffCollapseUnchangedRegions),
      automaticLayout: true,
      renderOverviewRuler: true,
      scrollbar: diffEditorScrollbarOptions,
      padding: MONACO_TOP_PADDING,
      find: monacoFindOptions,
      unicodeHighlight
    }),
    [
      unicodeHighlight,
      editable,
      sideBySide,
      diffTypography,
      glyphMargin,
      diffWordWrap,
      diffShowWhitespace,
      diffCollapseUnchangedRegions
    ]
  )
}
