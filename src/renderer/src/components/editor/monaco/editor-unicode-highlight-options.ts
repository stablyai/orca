import type { editor } from 'monaco-editor'

// Pin includeStrings: Monaco validates a missing value as 'inUntrustedWorkspace' (false when trusted), not true.
export function buildEditorUnicodeHighlightOptions(
  language: string,
  highlightAmbiguous: boolean | undefined
): editor.IUnicodeHighlightOptions {
  return {
    ambiguousCharacters: highlightAmbiguous !== false && language !== 'markdown',
    includeStrings: true
  }
}
