import { useEffect, useEffectEvent, useState } from 'react'
import type { AgentJournalFreeTextInput } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import { useNativeChatViewMemory } from '../pane/ownership/native-chat-view-memory'
import {
  readNativeChatQuestionAnswerDraft,
  writeNativeChatQuestionAnswerDraft,
  type NativeChatQuestionForm
} from './native-chat-question-answer-draft'
import {
  useReportNativeChatQuestionDraft,
  type NativeChatQuestionCardDraft
} from './NativeChatQuestionCardParts'

// Answered or cancelled forms are never told they're done (a Cancel the host refuses keeps the card); keeping only
// the newest few bounds them per chat.
const QUESTION_FORMS = 'question-form:'
const MAX_KEPT_QUESTION_FORMS = 4

/** The card's step, picks and typed text, kept with its chat tab under the prompt's identity when it has one. */
export function useNativeChatQuestionForm({
  prompt,
  freeTextInputs,
  draft,
  memoryKey,
  draftSessionId
}: {
  prompt: AskPrompt
  freeTextInputs?: readonly (AgentJournalFreeTextInput | undefined)[]
  draft?: NativeChatQuestionCardDraft
  memoryKey?: string
  draftSessionId?: string
}) {
  const memory = useNativeChatViewMemory<NativeChatQuestionForm>(
    memoryKey === undefined ? undefined : `${QUESTION_FORMS}${memoryKey}`,
    MAX_KEPT_QUESTION_FORMS
  )
  const [saved] = useState(
    () =>
      memory.saved ??
      (draftSessionId !== undefined && memoryKey !== undefined
        ? readNativeChatQuestionAnswerDraft(draftSessionId, memoryKey, prompt)
        : undefined)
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
    if (draftSessionId !== undefined && memoryKey !== undefined) {
      const isBlank =
        form.selections.every((picks) => picks.every((pick) => pick < 0)) &&
        form.otherText.every((text, qi) => text === (freeTextInputs?.[qi]?.initialValue ?? ''))
      writeNativeChatQuestionAnswerDraft(draftSessionId, memoryKey, prompt, isBlank ? null : form)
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
