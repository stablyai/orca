import { useLayoutEffect, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { useSyntaxColorScheme } from '@/lib/syntax-highlighting/syntax-color-scheme'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  configureComposerMarkdown,
  setComposerCodeLanguage,
  type ComposerCodeLanguageRequest
} from './native-chat-composer-markdown'
import { NativeChatCodeLanguagePicker } from './NativeChatCodeLanguagePicker'
import { isNativeChatComposerEditorDisposed } from '../native-chat-composer-editor-owner'
import { mirrorComposerMarkdownFocus } from './native-chat-composer-format'

/** Applies the Markdown setting to the composer's editor and renders its code language picker. */
export function useNativeChatComposerMarkdown(
  editor: Editor | null,
  shortcuts: boolean
): React.JSX.Element {
  const enabled = useAppStoreKey(
    'settings',
    (settings) => settings?.nativeChatComposerMarkdown !== false
  )
  const colorScheme = useSyntaxColorScheme()
  const [request, setRequest] = useState<ComposerCodeLanguageRequest | null>(null)
  // A request belongs to the editor it was opened in.
  useLayoutEffect(() => setRequest(null), [editor])
  useLayoutEffect(() => {
    if (editor && !isNativeChatComposerEditorDisposed(editor)) {
      configureComposerMarkdown(editor, {
        enabled,
        shortcuts,
        colorScheme,
        onPickLanguage: setRequest
      })
      mirrorComposerMarkdownFocus(editor)
    }
  }, [editor, enabled, shortcuts, colorScheme])
  return (
    <NativeChatCodeLanguagePicker
      request={request}
      onClose={() => setRequest(null)}
      onEscape={() => {
        if (editor && !isNativeChatComposerEditorDisposed(editor)) {
          editor.commands.focus()
        }
      }}
      onPick={(language) => {
        if (editor && request && !isNativeChatComposerEditorDisposed(editor)) {
          setComposerCodeLanguage(editor, request, language)
          editor.commands.focus()
        }
        setRequest(null)
      }}
    />
  )
}
