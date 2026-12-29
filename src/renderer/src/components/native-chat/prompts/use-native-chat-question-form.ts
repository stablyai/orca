import { useContext, useEffect, useState } from 'react'
import type { AgentJournalFreeTextInput } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import {
  NativeChatViewTabContext,
  useNativeChatViewMemory,
  type NativeChatViewTab
} from '../pane/ownership/native-chat-view-memory'
import {
  useReportNativeChatQuestionDraft,
  type NativeChatQuestionCardDraft
} from './NativeChatQuestionCardParts'

type QuestionForm = { index: number; selections: number[][]; otherText: string[] }

// Answered or cancelled forms are never told they're done (a Cancel the host refuses keeps the card); keeping only
// the newest few bounds them per chat.
const QUESTION_FORMS = 'question-form:'
const MAX_KEPT_QUESTION_FORMS = 4
const SAVED_QUESTION_FORM = 'orca:nativeChatQuestionForm:v1:'

export function readNativeChatQuestionForm(
  tab: NativeChatViewTab,
  memoryKey: string
): QuestionForm | undefined {
  try {
    const raw = sessionStorage.getItem(`${SAVED_QUESTION_FORM}${tab.tabId}`)
    if (!raw) {
      return undefined
    }
    const saved: unknown = JSON.parse(raw)
    if (typeof saved !== 'object' || saved === null || !('key' in saved) || !('form' in saved)) {
      return undefined
    }
    if (saved.key !== JSON.stringify([tab.conversation, memoryKey])) {
      return undefined
    }
    const form = saved.form
    if (
      typeof form !== 'object' ||
      form === null ||
      !('index' in form) ||
      !('selections' in form) ||
      !('otherText' in form) ||
      typeof form.index !== 'number' ||
      !Number.isSafeInteger(form.index) ||
      form.index < 0 ||
      !Array.isArray(form.selections) ||
      !form.selections.every(
        (row: unknown) => Array.isArray(row) && row.every(Number.isSafeInteger)
      ) ||
      !Array.isArray(form.otherText) ||
      !form.otherText.every((value: unknown) => typeof value === 'string')
    ) {
      return undefined
    }
    return { index: form.index, selections: form.selections, otherText: form.otherText }
  } catch {
    return undefined
  }
}

export function writeNativeChatQuestionForm(
  tab: NativeChatViewTab,
  memoryKey: string,
  form: QuestionForm
): void {
  try {
    // shortcut: one saved question per tab, use the draft database if concurrent question cards need recovery.
    sessionStorage.setItem(
      `${SAVED_QUESTION_FORM}${tab.tabId}`,
      JSON.stringify({ key: JSON.stringify([tab.conversation, memoryKey]), form })
    )
  } catch {
    // Storage can be unavailable or full; the live tab still holds the answer.
  }
}

/** The card's step, picks and typed text, kept with its chat tab under the prompt's identity when it has one. */
export function useNativeChatQuestionForm({
  prompt,
  freeTextInputs,
  draft,
  memoryKey
}: {
  prompt: AskPrompt
  freeTextInputs?: readonly (AgentJournalFreeTextInput | undefined)[]
  draft?: NativeChatQuestionCardDraft
  memoryKey?: string
}) {
  const tab = useContext(NativeChatViewTabContext)
  const [restored] = useState(() => {
    const saved =
      tab && memoryKey !== undefined ? readNativeChatQuestionForm(tab, memoryKey) : undefined
    return saved &&
      saved.index < prompt.questions.length &&
      saved.selections.length === prompt.questions.length &&
      saved.otherText.length === prompt.questions.length
      ? saved
      : undefined
  })
  const memory = useNativeChatViewMemory<QuestionForm>(
    memoryKey === undefined ? undefined : `${QUESTION_FORMS}${memoryKey}`,
    MAX_KEPT_QUESTION_FORMS
  )
  const [index, setIndex] = useState(() => memory.saved?.index ?? restored?.index ?? 0)
  // Use indices because labels can repeat and the agent commits numbered rows.
  const [selections, setSelections] = useState<number[][]>(
    () =>
      draft?.selections ??
      memory.saved?.selections ??
      restored?.selections ??
      prompt.questions.map(() => [])
  )
  const [otherText, setOtherText] = useState<string[]>(
    () =>
      draft?.otherText ??
      memory.saved?.otherText ??
      restored?.otherText ??
      prompt.questions.map((_, qi) => freeTextInputs?.[qi]?.initialValue ?? '')
  )
  useReportNativeChatQuestionDraft(draft, selections, otherText)
  const { write } = memory
  useEffect(() => {
    const form = { index, selections, otherText }
    write(form)
    if (tab && memoryKey !== undefined) {
      writeNativeChatQuestionForm(tab, memoryKey, form)
    }
  }, [write, tab, memoryKey, index, selections, otherText])
  return {
    index,
    setIndex,
    selections,
    setSelections,
    otherText,
    setOtherText
  }
}
