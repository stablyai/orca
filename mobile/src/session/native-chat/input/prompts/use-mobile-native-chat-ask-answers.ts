// The answer card's picks and typed words per question, seeded from a saved draft when its owner keeps
// one (an item's card, so closing the item doesn't lose them), and reported back as they change.
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { AgentJournalFreeTextInput } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'

/** The pick of the free-text "Other…" row, never a real option's index. */
export const ASK_OTHER_PICK = -1

/** One question's unsent picks and typed words. */
export type MobileNativeChatAskDraft = { picks: readonly number[]; other: string }

export type AskAnswerEditor = (key: string, value: (current: string) => string) => boolean

/** Each edit reports all shown answers and the key of the question that changed. */
export type MobileNativeChatAskDrafts = {
  /** A card reopened during dictation can receive a late answer even on a different step. */
  editors?: Set<AskAnswerEditor>
  /** Lists the card in `openAskCards` while it is on screen. */
  cardKey?: string
  /** Whether dictated words may land now; otherwise they go to the clipboard. */
  takesDictation?: boolean
  saved?: Readonly<Record<string, MobileNativeChatAskDraft>>
  onChange: (questions: Record<string, MobileNativeChatAskDraft>, editedKey?: string) => void
  /** The question a several-question card was left on, and each move to another. */
  step?: number
  onStep?: (index: number) => void
}

// The cards on screen for each prompt, so words arriving after one was reopened show up in it.
const openCards = new Map<string, Set<AskAnswerEditor>>()

export function openAskCards(cardKey: string): readonly AskAnswerEditor[] {
  return [...(openCards.get(cardKey) ?? [])]
}

export function useMobileNativeChatAskAnswers(
  prompt: AskPrompt,
  freeTextInputs: readonly (AgentJournalFreeTextInput | undefined)[] | undefined,
  questionKeys: readonly string[] | undefined,
  drafts: MobileNativeChatAskDrafts | undefined
) {
  const seed = (qi: number): { picks: number[]; other: string } => {
    const key = questionKeys?.[qi]
    const saved = key === undefined ? undefined : drafts?.saved?.[key]
    return {
      picks: [...(saved?.picks ?? [])],
      other: saved?.other ?? freeTextInputs?.[qi]?.initialValue ?? ''
    }
  }
  const [selections, setSelections] = useState<number[][]>(() =>
    prompt.questions.map((_, qi) => seed(qi).picks)
  )
  const [otherText, setOtherText] = useState<string[]>(() =>
    prompt.questions.map((_, qi) => seed(qi).other)
  )
  // Each question's latest answer by key, as the edits set it, so a save never reads an older render's.
  const latest = useRef<Record<string, MobileNativeChatAskDraft>>({ ...drafts?.saved })
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const otherTextRef = useRef(otherText)
  const selectionsRef = useRef(selections)
  const questionKeysRef = useRef(questionKeys)
  const draftsRef = useRef(drafts)
  useLayoutEffect(() => {
    otherTextRef.current = otherText
    selectionsRef.current = selections
    questionKeysRef.current = questionKeys
    draftsRef.current = drafts
  })
  const save = (qi: number, change: Partial<MobileNativeChatAskDraft>): boolean => {
    const keys = questionKeysRef.current
    const currentDrafts = draftsRef.current
    const key = keys?.[qi]
    if (!currentDrafts || !keys || key === undefined) {
      return false
    }
    const shown = (at: number): MobileNativeChatAskDraft => ({
      picks: selectionsRef.current[at] ?? [],
      other: otherTextRef.current[at] ?? ''
    })
    latest.current[key] = { ...shown(qi), ...latest.current[key], ...change }
    currentDrafts.onChange(
      Object.fromEntries(keys.map((k, at) => [k, latest.current[k] ?? shown(at)])),
      key
    )
    return true
  }
  /** Sets every question's picks after one question's change. */
  const setPicks = (qi: number, next: number[][]): void => {
    selectionsRef.current = next
    setSelections(next)
    save(qi, { picks: next[qi] ?? [] })
  }
  const setOther = (
    qi: number,
    value: string | ((current: string) => string),
    draftOnly = false
  ): boolean => {
    const current = otherTextRef.current[qi] ?? ''
    const resolved = typeof value === 'function' ? value(current) : value
    const next = [...otherTextRef.current]
    next[qi] = resolved
    otherTextRef.current = next
    const saved = save(qi, { other: resolved })
    if (!draftOnly) {
      setOtherText(next)
      return true
    }
    return saved
  }
  const setOtherByKey = (key: string, value: (current: string) => string): boolean => {
    if (draftsRef.current?.takesDictation === false) {
      return false
    }
    const keys = questionKeysRef.current
    const qi = keys ? keys.indexOf(key) : Number(key)
    if (qi < 0 || Number.isNaN(qi) || (!keys && qi >= otherTextRef.current.length)) {
      return false
    }
    return setOther(qi, value, !mountedRef.current)
  }
  const editors = drafts?.editors
  const edit = useEffectEvent(setOtherByKey)
  useLayoutEffect(() => {
    if (editors) {
      const editor: AskAnswerEditor = (key, value) => edit(key, value)
      editors.add(editor)
      return () => void editors.delete(editor)
    }
  }, [editors])
  /** Words that reached the saved draft while another screen covered this card. */
  const showSaved = useEffectEvent(() => {
    const keys = questionKeysRef.current ?? []
    const saved = draftsRef.current?.saved
    const next = otherTextRef.current.map((shown, qi) => saved?.[keys[qi]!]?.other ?? shown)
    if (next.some((text, qi) => text !== otherTextRef.current[qi])) {
      latest.current = { ...latest.current, ...saved }
      otherTextRef.current = next
      setOtherText(next)
    }
  })
  const cardKey = drafts?.cardKey
  useLayoutEffect(() => {
    if (cardKey === undefined) {
      return
    }
    showSaved()
    const card: AskAnswerEditor = (key, value) => edit(key, value)
    const cards = openCards.get(cardKey) ?? new Set()
    openCards.set(cardKey, cards.add(card))
    return () => {
      cards.delete(card)
      if (cards.size === 0 && openCards.get(cardKey) === cards) {
        openCards.delete(cardKey)
      }
    }
  }, [cardKey])
  // What each of this render's questions opens with, for a line carried in when the prompt changes.
  const seeds = prompt.questions.map((_, qi) => seed(qi))
  // As useState gives them: React's own setters, which the card calls while carrying lines over.
  return [
    [selections, setSelections],
    [otherText, setOtherText],
    { setPicks, setOther, setOtherByKey, seeds }
  ] as const
}
