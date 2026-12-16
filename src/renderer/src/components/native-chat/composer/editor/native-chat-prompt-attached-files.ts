import type { JSONContent } from '@tiptap/react'
import { NativeChatFileReference } from './native-chat-prompt-document'

/** Paths of files attached as pills (picker, drop, pasted path); typed or pasted text has none. */
export function promptAttachedFiles(document: JSONContent | undefined): string[] {
  if (!document) {
    return []
  }
  const path = document.attrs?.path
  const own =
    document.type === NativeChatFileReference.name && typeof path === 'string' && path.length > 0
      ? [path]
      : []
  return [...own, ...(document.content ?? []).flatMap((child) => promptAttachedFiles(child))]
}
