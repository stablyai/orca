import type { JSONContent } from '@tiptap/react'
import {
  isNativeChatPickedSkillDraft,
  nativeChatCommandTokenPosition
} from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { projectNativeChatPastedText } from '../../paste/native-chat-composer-pasted-text-references'
import { NativeChatSkill } from '../editor/native-chat-prompt-document'
import { promptLeafString } from '../editor/native-chat-prompt-document-text'

/** True when `document` holds a picked skill pill for `token` at plain-text `offset`. */
export function promptHasSkillAtOffset(
  document: JSONContent | undefined,
  offset: number,
  token: string
): boolean {
  if (!document || document.type !== 'doc' || offset < 0) {
    return false
  }
  let cursor = 0
  for (const [index, block] of (document.content ?? []).entries()) {
    if (index > 0) {
      cursor += 1
    }
    if (cursor > offset) {
      return false
    }
    for (const node of block.content ?? []) {
      if (node.type === 'text' && !node.text) {
        continue
      }
      if (cursor === offset) {
        return (
          node.type === NativeChatSkill.name &&
          typeof node.attrs?.token === 'string' &&
          node.attrs.token === token
        )
      }
      cursor += promptLeafString(node.type, node.attrs, node.text).length
      if (cursor > offset) {
        return false
      }
    }
  }
  return false
}

/** Resolve a command-position picked skill token from the persisted draft or its Tiptap pill. */
export function resolveStoredNativeChatSkillOrigin(
  draftScopeKey: string,
  value: string
): string | null {
  const stored = readNativeChatComposerDraft(draftScopeKey)
  const matchesStoredText =
    stored.text === value ||
    (stored.pastedTextFiles !== undefined &&
      projectNativeChatPastedText(stored.text, stored.pastedTextFiles) === value)
  if (!matchesStoredText) {
    return null
  }
  if (stored.skillOrigin && isNativeChatPickedSkillDraft(stored.skillOrigin, stored.text)) {
    return stored.skillOrigin
  }
  const command = stored.document ? nativeChatCommandTokenPosition(stored.text) : null
  return command !== null &&
    promptHasSkillAtOffset(stored.document, command.tokenStart, command.token)
    ? command.token
    : null
}
