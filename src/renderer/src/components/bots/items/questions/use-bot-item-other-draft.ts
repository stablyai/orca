// Other…'s editor draft. Its answer is kept, held and posted in the sent form (its words, then a
// routing note per mentioned chat or terminal); the editor holds those mentions as chips, in a draft
// of its own that lives only while the field shows.
import { useId, useLayoutEffect, useRef, type RefObject } from 'react'
import { EDIT_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { splitAgentReferenceNotes } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import type { NativeChatComposerInput } from '../../../native-chat/composer/editor/native-chat-composer-input'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import { restoreNativeChatAgentReferences } from '@/store/native-chat/drafts/native-chat-agent-reference-restore'
import { serializeNativeChatAgentReferences } from '../../../native-chat/composer/pickers/native-chat-agent-reference-send'
import { closeNativeChatEditDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import {
  openNativeChatEditDraft,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { useNativeChatDraft } from '../../../native-chat/drafts/use-native-chat-draft'

export const BOT_ITEM_OTHER_LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/g

/** An answer is one line; only the notes after it keep theirs. */
function oneLineAnswer(sent: string): string {
  const body = splitAgentReferenceNotes(sent)?.body ?? sent
  return body.replace(BOT_ITEM_OTHER_LINE_BREAK, ' ') + sent.slice(body.length)
}

export function useBotItemOtherDraft({
  value,
  onChange,
  inputRef,
  hostKey,
  isComposing
}: {
  /** The answer in the sent form; words with no mention are the same in both. */
  value: string
  onChange: (value: string) => void
  inputRef: RefObject<NativeChatComposerInput | null>
  /** The host the mentioned chats and terminals are on. */
  hostKey: string
  isComposing: () => boolean
}) {
  const scopeKey = `${EDIT_DRAFT_SCOPE_PREFIX}other-${useId()}`
  const { draft, setDraft, flushDraftAppends } = useNativeChatDraft(scopeKey, isComposing)
  /** The value the draft stands for; null until the draft is open. */
  const known = useRef<string | null>(null)
  /** The draft text the editor and `known` have. */
  const shown = useRef(draft)
  useLayoutEffect(
    () => () => {
      known.current = null
      closeNativeChatEditDraft(scopeKey)
    },
    [scopeKey]
  )
  useLayoutEffect(() => {
    if (value === known.current) {
      return
    }
    known.current = value
    const sent = splitAgentReferenceNotes(value)
    const opened = sent
      ? restoreNativeChatAgentReferences(promptTextContent(sent.body), sent.mentions, hostKey)
      : { text: value }
    shown.current = opened.text
    openNativeChatEditDraft(scopeKey, { ...opened, images: [] })
    // After the commit: chips render with flushSync, which an effect can't run.
    queueMicrotask(() => {
      const input = inputRef.current
      if (input && shown.current === opened.text) {
        input.value = opened.text
        input.setSelectionRange(opened.text.length, opened.text.length)
      }
    })
  }, [value, scopeKey, hostKey, inputRef])
  useLayoutEffect(() => {
    if (draft === shown.current) {
      return
    }
    shown.current = draft
    const input = inputRef.current
    // A pick can write the draft alone; the editor then takes it.
    if (input && !isComposing() && input.value !== draft) {
      input.value = draft
    }
    const { document, pastedTextFiles } = readNativeChatComposerDraft(scopeKey)
    const sent = oneLineAnswer(serializeNativeChatAgentReferences(draft, document, pastedTextFiles))
    known.current = sent
    onChange(sent)
  }, [draft, scopeKey, inputRef, isComposing, onChange])
  return { scopeKey, draft, setDraft, flushDraftAppends }
}
