import type { JSONContent } from '@tiptap/react'
import {
  promptLeafString,
  SKILL_NODE
} from '../../../../store/native-chat/drafts/native-chat-prompt-document-text'

// Kimi ACP expands one /skill:name at offset zero. Only move a picked pill, never typed examples.
export function kimiSkillPrompt(text: string, document: JSONContent | undefined): string {
  if (!document || !text.includes('/skill:') || text.trimStart().startsWith('/')) {
    return text
  }
  let rendered = ''
  let picked: { offset: number; token: string } | undefined
  for (const [index, block] of (document.content ?? []).entries()) {
    if (index > 0) {
      rendered += '\n'
    }
    for (const node of block.content ?? []) {
      const value = promptLeafString(node.type, node.attrs, node.text)
      if (node.type === SKILL_NODE) {
        if (picked || !/^\/skill:\S+$/.test(value)) {
          return text
        }
        picked = { offset: rendered.length, token: value }
      }
      rendered += value
    }
  }
  if (!picked || rendered.trimEnd() !== text.trimEnd()) {
    return text
  }
  const before = text.slice(0, picked.offset)
  const after = text.slice(picked.offset + picked.token.length)
  // The picker inserts one space after the pill. Keep the user's spacing and line breaks.
  const args = before + (/\s$/.test(before) ? after.replace(/^ /, '') : after)
  return `${picked.token} ${args.trimEnd()}`
}
