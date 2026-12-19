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
import { monacoFindOptions } from '../../monaco/monaco-find-options'
import { useMonacoOverflowWidgetOptions } from '../../monaco/use-monaco-overflow-widgets'
import { MONACO_TOP_PADDING } from '../../monaco/monaco-surface-insets'
import { buildEditorUnicodeHighlightOptions } from '../../monaco/editor-unicode-highlight-options'

/** DiffViewer's DiffEditor options, from its props and the diff settings. */
export function useDiffViewerEditorOptions(
  language: string,
  editable: boolean | undefined,
  sideBySide: boolean,
  diffWordWrap: boolean | undefined
): editor.IDiffEditorConstructionOptions {
  const diffShowWhitespace = useAppStoreKey('settings', (settings) => settings?.diffShowWhitespace)
  const diffCollapseUnchangedRegions = useAppStoreKey(
    'settings',
    (settings) => settings?.diffCollapseUnchangedRegions
  )
  const diffTypography = useEditorTypography('diff')
  const widgetOptions = useMonacoOverflowWidgetOptions()
  // Why: @monaco-editor/react calls updateOptions whenever this object's identity changes.
  return useMemo<editor.IDiffEditorConstructionOptions>(
    () => ({
      dropIntoEditor: { enabled: false },
      ...widgetOptions,
      find: monacoFindOptions,
      readOnly: !editable,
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
      padding: MONACO_TOP_PADDING,
      unicodeHighlight: buildEditorUnicodeHighlightOptions(language)
    }),
    [
      language,
      editable,
      widgetOptions,
      sideBySide,
      diffTypography,
      diffWordWrap,
      diffShowWhitespace,
      diffCollapseUnchangedRegions
    ]
  )
}
