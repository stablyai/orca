import type { JSONContent } from '@tiptap/react'
import { isNativeChatPickedSkillDraft } from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import { promptLeafString, SKILL_NODE } from './native-chat-prompt-document-text'

function safePromptLeafLength(node: JSONContent): number | null {
  if (typeof node.type !== 'string') {
    return null
  }
  if (node.type === 'text') {
    return typeof node.text === 'string' ? node.text.length : null
  }
  if (node.type === 'hardBreak') {
    return 1
  }
  try {
    const attrs =
      typeof node.attrs === 'object' && node.attrs !== null && !Array.isArray(node.attrs)
        ? node.attrs
        : undefined
    return promptLeafString(node.type, attrs, undefined).length
  } catch {
    return null
  }
}

/** Monotonic single-pass cursor over `document` for ascending plain-text offsets. */
function createPromptSkillCursor(
  document: JSONContent
): (offset: number, token: string) => boolean {
  if (document.type !== 'doc' || !Array.isArray(document.content)) {
    return () => false
  }
  const blocks = document.content
  let blockIndex = 0
  let nodeIndex = 0
  let cursor = 0
  let broken = false

  return (offset: number, token: string): boolean => {
    if (broken || offset < 0 || offset < cursor) {
      return false
    }
    while (blockIndex < blocks.length) {
      const block = blocks[blockIndex]
      const nodes = block && Array.isArray(block.content) ? block.content : null
      while (nodes && nodeIndex < nodes.length) {
        const node = nodes[nodeIndex]
        if (!node || (node.type === 'text' && node.text === '')) {
          nodeIndex += 1
          continue
        }
        if (cursor === offset) {
          return (
            node.type === SKILL_NODE &&
            typeof node.attrs?.token === 'string' &&
            node.attrs.token === token
          )
        }
        if (cursor > offset) {
          return false
        }
        const length = safePromptLeafLength(node)
        if (length === null) {
          broken = true
          return false
        }
        cursor += length
        nodeIndex += 1
        if (cursor > offset) {
          return false
        }
      }
      if (cursor > offset) {
        return false
      }
      blockIndex += 1
      nodeIndex = 0
      if (blockIndex < blocks.length) {
        cursor += 1
      }
    }
    return false
  }
}

/** True when `document` holds a picked skill pill for `token` at plain-text `offset`. */
export function promptHasSkillAtOffset(
  document: JSONContent | undefined,
  offset: number,
  token: string
): boolean {
  return document ? createPromptSkillCursor(document)(offset, token) : false
}

/** Validate `skillOrigin` against `text`, requiring a live `nativeChatSkill` pill when `document` exists. */
export function isNativeChatDocumentPickedSkill(
  skillOrigin: string | null | undefined,
  text: string,
  document: JSONContent | undefined
): boolean {
  return isNativeChatPickedSkillDraft(
    skillOrigin,
    text,
    document ? createPromptSkillCursor(document) : undefined
  )
}
