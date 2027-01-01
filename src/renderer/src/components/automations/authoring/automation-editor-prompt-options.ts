import type { editor } from 'monaco-editor'
import { MONACO_BASE_OPTIONS } from '@/components/editor/monaco/monaco-base-options'
import { monacoFindOptions } from '@/components/editor/monaco/monaco-find-options'
import type { MonacoTypographyOptions } from '@/lib/editor/appearance/editor-typography'

export function buildAutomationPromptEditorOptions(args: {
  ariaLabel: string
  typography: MonacoTypographyOptions
  placeholder: string
}): editor.IStandaloneEditorConstructionOptions {
  return {
    ariaLabel: args.ariaLabel,
    automaticLayout: true,
    contextmenu: true,
    ...MONACO_BASE_OPTIONS,
    folding: false,
    ...args.typography,
    find: monacoFindOptions,
    glyphMargin: false,
    hover: { enabled: false },
    lineDecorationsWidth: 16,
    lineNumbers: 'off',
    lineNumbersMinChars: 0,
    links: false,
    minimap: { enabled: false },
    overviewRulerBorder: false,
    overviewRulerLanes: 0,
    padding: { top: 12, bottom: 12 },
    placeholder: args.placeholder,
    parameterHints: { enabled: false },
    quickSuggestions: false,
    renderLineHighlight: 'none',
    scrollBeyondLastLine: false,
    scrollbar: {
      alwaysConsumeMouseWheel: false,
      horizontalScrollbarSize: 8,
      verticalScrollbarSize: 8
    },
    stickyScroll: { enabled: false },
    suggestOnTriggerCharacters: false,
    tabSize: 2,
    wordBasedSuggestions: 'off',
    wordWrap: 'on'
  }
}
