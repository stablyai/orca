import { useLayoutEffect, useState } from 'react'
import type { Editor } from '@tiptap/core'
import { useAppStore } from '@/store'
import {
  configureComposerMarkdown,
  setComposerCodeLanguage,
  type ComposerCodeLanguageRequest
} from './native-chat-composer-markdown'
import { NativeChatCodeLanguagePicker } from './NativeChatCodeLanguagePicker'

/** Applies the Markdown setting to the composer's editor and renders its code language picker. */
export function useNativeChatComposerMarkdown(editor: Editor | null): React.JSX.Element {
  const enabled = useAppStore((s) => s.settings?.nativeChatComposerMarkdown !== false)
  const [request, setRequest] = useState<ComposerCodeLanguageRequest | null>(null)
  useLayoutEffect(() => {
    if (editor) {
      configureComposerMarkdown(editor, { enabled, onPickLanguage: setRequest })
    }
  }, [editor, enabled])
  return (
    <NativeChatCodeLanguagePicker
      request={request}
      onClose={() => setRequest(null)}
      onPick={(language) => {
        if (editor && request) {
          setComposerCodeLanguage(editor, request.line, language)
          editor.commands.focus()
        }
        setRequest(null)
      }}
    />
  )
}
