import type { Editor } from '@tiptap/core'
import { useCallback, useLayoutEffect, useRef } from 'react'
import type { NativeChatPastedSkills } from '../pickers/use-native-chat-pasted-skills'
import { pastePromptText } from './native-chat-pasted-skill-pills'

/** Pastes text into the prompt; skills it names that the chat still reads turn into pills later,
 *  while the box shows the same draft. */
export function useNativeChatPasteText(
  editor: Editor,
  scopeKey: string | undefined,
  skills: NativeChatPastedSkills | undefined,
  readMentionHost: () => string | null | undefined
): (text: string) => void {
  const waits = useRef(new Set<() => void>())
  useLayoutEffect(() => {
    const pending = waits.current
    // The editor outlives its draft: another chat's text takes this one's place in it.
    return () => {
      pending.forEach((stop) => stop())
      pending.clear()
    }
  }, [editor, scopeKey, skills])
  return useCallback(
    (text) => {
      const stop: (() => void) | undefined = pastePromptText(
        editor,
        text,
        readMentionHost(),
        skills,
        () => {
          if (stop) {
            waits.current.delete(stop)
          }
        }
      )
      if (stop) {
        waits.current.add(stop)
      }
    },
    [editor, skills, readMentionHost]
  )
}
