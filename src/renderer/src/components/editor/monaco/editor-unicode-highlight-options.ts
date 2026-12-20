import type { editor } from 'monaco-editor'
import { useAppStoreKey } from '@/store/use-app-store-keys'

// Keep options stable across keystrokes. Monaco otherwise updates the editor on every render.
const enabled: editor.IUnicodeHighlightOptions = { ambiguousCharacters: true, includeStrings: true }
const disabled: editor.IUnicodeHighlightOptions = {
  ambiguousCharacters: false,
  includeStrings: true
}

export function useEditorUnicodeHighlightOptions(
  language: string
): editor.IUnicodeHighlightOptions {
  const highlight = useAppStoreKey('settings', (s) => s?.editorHighlightAmbiguousCharacters)
  return language !== 'markdown' && highlight !== false ? enabled : disabled
}
