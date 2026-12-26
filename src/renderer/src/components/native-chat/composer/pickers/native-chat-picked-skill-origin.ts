import {
  isNativeChatPickedSkillDraft,
  nativeChatCommandTokenPosition
} from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { projectNativeChatPastedText } from '@/store/native-chat/drafts/native-chat-composer-pasted-text-references'
import {
  isNativeChatDocumentPickedSkill,
  promptHasSkillAtOffset
} from '@/store/native-chat/drafts/native-chat-prompt-skill-offset'

function matchesStoredDraftText(
  stored: ReturnType<typeof readNativeChatComposerDraft>,
  value: string
): boolean {
  return (
    stored.text === value ||
    (stored.pastedTextFiles !== undefined &&
      projectNativeChatPastedText(stored.text, stored.pastedTextFiles) === value)
  )
}

/** True while `origin` still matches the draft (and its Tiptap skill pill when a document exists). */
export function isLiveNativeChatSkillOrigin(
  draftScopeKey: string,
  value: string,
  origin: string
): boolean {
  const stored = readNativeChatComposerDraft(draftScopeKey)
  return matchesStoredDraftText(stored, value) && stored.document
    ? isNativeChatDocumentPickedSkill(origin, stored.text, stored.document)
    : isNativeChatPickedSkillDraft(origin, value)
}

/** Resolve a command-position picked skill token, requiring a live pill whenever the draft has a Tiptap document. */
export function resolveNativeChatSkillOrigin(
  draftScopeKey: string,
  value: string,
  refOrigin: string | null
): string | null {
  const stored = readNativeChatComposerDraft(draftScopeKey)
  const matchesStored = matchesStoredDraftText(stored, value)
  if (matchesStored && stored.document) {
    const command = nativeChatCommandTokenPosition(stored.text)
    if (
      command !== null &&
      promptHasSkillAtOffset(stored.document, command.tokenStart, command.token)
    ) {
      return command.token
    }
    if (refOrigin && isNativeChatDocumentPickedSkill(refOrigin, stored.text, stored.document)) {
      return refOrigin
    }
    return stored.skillOrigin &&
      stored.skillOrigin !== refOrigin &&
      isNativeChatDocumentPickedSkill(stored.skillOrigin, stored.text, stored.document)
      ? stored.skillOrigin
      : null
  }
  if (refOrigin && isNativeChatPickedSkillDraft(refOrigin, value)) {
    return refOrigin
  }
  if (!matchesStored) {
    return null
  }
  return stored.skillOrigin && isNativeChatPickedSkillDraft(stored.skillOrigin, stored.text)
    ? stored.skillOrigin
    : null
}
