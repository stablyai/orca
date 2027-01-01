import { useEffect, useEffectEvent, useState } from 'react'
import type { AgentJournalFreeTextInput } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import { useNativeChatViewMemory } from '../pane/ownership/native-chat-view-memory'
import { ASYNC_FORM_PREFIX } from './native-chat-async-question-draft'
import {
  readNativeChatQuestionAnswerDraft,
  writeNativeChatQuestionAnswerDraft,
  type NativeChatQuestionAnswerDraftKey,
  type NativeChatQuestionForm
} from './native-chat-question-answer-draft'
import {
  useReportNativeChatQuestionDraft,
  type NativeChatQuestionCardDraft
} from './NativeChatQuestionCardParts'

// Answered or cancelled forms are never told they're done (a Cancel the host refuses keeps the card); keeping only
// the newest few bounds them per chat.
const MAX_KEPT_QUESTION_FORMS = 4

/** The card's step, picks and typed text, kept with its chat tab under the prompt's identity when it has one. */
export function useNativeChatQuestionForm({
  prompt,
  freeTextInputs,
  draft,
  memoryKey,
  savedAnswer
}: {
  prompt: AskPrompt
  freeTextInputs?: readonly (AgentJournalFreeTextInput | undefined)[]
  draft?: NativeChatQuestionCardDraft
  memoryKey?: string
  savedAnswer?: NativeChatQuestionAnswerDraftKey
}) {
  // Switching between blocking questions in a group must not evict an async answer.
  const prefix = memoryKey?.startsWith('async-question:') ? ASYNC_FORM_PREFIX : 'question-form:'
  const memory = useNativeChatViewMemory<NativeChatQuestionForm>(
    memoryKey === undefined ? undefined : `${prefix}${memoryKey}`,
    MAX_KEPT_QUESTION_FORMS
  )
  const [saved] = useState(
    () => memory.saved ?? (savedAnswer ? readNativeChatQuestionAnswerDraft(savedAnswer) : undefined)
  )
  const [index, setIndex] = useState(() => saved?.index ?? 0)
  // Use indices because labels can repeat and the agent commits numbered rows.
  const [selections, setSelections] = useState<number[][]>(
    () => draft?.selections ?? saved?.selections ?? prompt.questions.map(() => [])
  )
  const [otherText, setOtherText] = useState<string[]>(
    () =>
      draft?.otherText ??
      saved?.otherText ??
      prompt.questions.map((_, qi) => freeTextInputs?.[qi]?.initialValue ?? '')
  )
  useReportNativeChatQuestionDraft(draft, selections, otherText)
  const { write } = memory
  const save = useEffectEvent((form: NativeChatQuestionForm) => {
    write(form)
    // A card mounted again must not bring back an answer that already left for the message box.
    const isUntouched =
      saved !== undefined &&
      form.otherText === saved.otherText &&
      form.selections === saved.selections
    if (savedAnswer && !(isUntouched && !readNativeChatQuestionAnswerDraft(savedAnswer))) {
      const isBlank =
        form.selections.every((picks) => picks.every((pick) => pick < 0)) &&
        form.otherText.every((text, qi) => text === (freeTextInputs?.[qi]?.initialValue ?? ''))
      writeNativeChatQuestionAnswerDraft(savedAnswer, isBlank ? null : form)
    }
  })
  useEffect(() => save({ index, selections, otherText }), [write, index, selections, otherText])
  return {
    index,
    setIndex,
    selections,
    setSelections,
    otherText,
    setOtherText
  }
}
