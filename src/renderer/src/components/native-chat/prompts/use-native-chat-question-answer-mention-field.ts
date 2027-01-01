// Plain-text display, caret mapping, and atomic editing for bot mention tokens in a question answer textarea.
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject
} from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { botMentionsAt } from '#shared/bots/turns/bot-mention-context'
import {
  botMentionDisplay,
  draftAfterShownEdit,
  draftOffset,
  shownOffset,
  type BotMentionDisplay,
  type BotMentionSelection
} from '#shared/bots/turns/bot-mention-display'
import {
  matchMentionTrigger,
  replaceMentionRange
} from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatBotChatPicker } from '../native-chat-mention-chats'

const LINE_BREAKS = /[\r\n\u2028\u2029]/g

export function useQuestionAnswerMentionField({
  stepChanged,
  value,
  typedValue,
  oneLine,
  inputRef,
  mentionNameMatches,
  onChange,
  onChoose,
  onAfterEdit,
  onAfterInsert
}: {
  stepChanged: boolean
  value: string
  typedValue: boolean
  oneLine: boolean
  inputRef: RefObject<HTMLTextAreaElement | null>
  mentionNameMatches: ((query: string) => boolean) | undefined
  onChange: (value: string) => void
  onChoose: () => void
  onAfterEdit: (previous: string, next: string, nextCaret: number) => void
  onAfterInsert: () => void
}) {
  const display = useMemo<BotMentionDisplay>(
    () => (typedValue ? { text: value, spans: [] } : botMentionDisplay(value)),
    [typedValue, value]
  )
  const [caret, setCaret] = useState(value.length)
  const [focused, setFocused] = useState(false)
  if (stepChanged) {
    setCaret(value.length)
  }

  const effectiveCaret = Math.min(stepChanged ? value.length : caret, value.length)
  const shownSelectionRef = useRef<BotMentionSelection>({
    start: display.text.length,
    end: display.text.length
  })
  const valueRef = useRef(value)
  const caretRef = useRef(effectiveCaret)
  const [pendingCaret, setPendingCaret] = useState<{ pos: number; focus: boolean } | null>(null)
  const appliedCaretRef = useRef<{ pos: number; focus: boolean } | null>(null)

  useLayoutEffect(() => {
    valueRef.current = value
    caretRef.current = effectiveCaret
    if (stepChanged) {
      shownSelectionRef.current = { start: display.text.length, end: display.text.length }
    }
  }, [display.text.length, effectiveCaret, stepChanged, value])

  useLayoutEffect(() => {
    const field = inputRef.current
    if (!pendingCaret || appliedCaretRef.current === pendingCaret || !field) {
      return
    }
    appliedCaretRef.current = pendingCaret
    if (pendingCaret.focus) {
      field.focus()
    }
    if (document.activeElement === field) {
      field.setSelectionRange(pendingCaret.pos, pendingCaret.pos)
    }
  }, [inputRef, pendingCaret])

  const completeMention = useCallback(
    (token: string, name = '', from?: number) => {
      const liveValue = valueRef.current
      const liveCaret = Math.min(caretRef.current, liveValue.length)
      const start =
        from ?? matchMentionTrigger(liveValue.slice(0, liveCaret), mentionNameMatches)?.start
      if (start === undefined) {
        return
      }
      const result = replaceMentionRange(liveValue, start, liveCaret, token, name)
      const nextDraft = oneLine ? result.draft.replace(LINE_BREAKS, ' ') : result.draft
      const nextDisplay = botMentionDisplay(nextDraft)
      const nextShownCaret = shownOffset(nextDisplay, result.caret)
      setPendingCaret({ pos: nextShownCaret, focus: true })
      shownSelectionRef.current = { start: nextShownCaret, end: nextShownCaret }
      caretRef.current = result.caret
      setCaret(result.caret)
      onAfterInsert()
      onChoose()
      onChange(nextDraft)
    },
    [mentionNameMatches, onAfterInsert, onChange, onChoose, oneLine]
  )

  const applyEdit = useCallback(
    (field: HTMLTextAreaElement, raw: string, nextShown: string, composing: boolean): string => {
      const shownCaret = Math.max(
        0,
        (field.selectionEnd ?? raw.length) - (raw.length - nextShown.length)
      )
      if (typedValue) {
        if (nextShown !== raw && !composing) {
          field.value = nextShown
          field.setSelectionRange(shownCaret, shownCaret)
        }
        shownSelectionRef.current = { start: shownCaret, end: shownCaret }
        caretRef.current = shownCaret
        setCaret(shownCaret)
        return nextShown
      }
      const shownSelection = shownSelectionRef.current
      const edit =
        display.spans.length > 0
          ? draftAfterShownEdit(value, display, nextShown, shownSelection)
          : null
      const nextDraft = edit ? edit.draft : nextShown
      const nextDisplay = botMentionDisplay(nextDraft)
      const changedShown = nextDisplay.text !== nextShown
      const nextDraftCaret = changedShown
        ? (edit ?? draftAfterShownEdit(value, display, nextShown, shownSelection)).caret
        : draftOffset(nextDisplay, shownCaret)
      const targetShownCaret = shownOffset(nextDisplay, nextDraftCaret)
      if (!composing && (nextDisplay.text !== raw || changedShown)) {
        if (nextDraft === value) {
          field.value = nextDisplay.text
          field.setSelectionRange(targetShownCaret, targetShownCaret)
        } else {
          setPendingCaret({ pos: targetShownCaret, focus: false })
        }
      }
      shownSelectionRef.current = { start: targetShownCaret, end: targetShownCaret }
      caretRef.current = nextDraftCaret
      setCaret(nextDraftCaret)
      if (!focused && document.activeElement === field) {
        setFocused(true)
      }
      onAfterEdit(value, nextDraft, nextDraftCaret)
      return nextDraft
    },
    [display, focused, onAfterEdit, typedValue, value]
  )

  const syncSelection = useCallback(
    (field: HTMLTextAreaElement) => {
      const start = field.selectionStart ?? display.text.length
      const end = field.selectionEnd ?? start
      shownSelectionRef.current = { start, end }
      const nextCaret = draftOffset(display, end)
      caretRef.current = nextCaret
      setCaret(nextCaret)
      onAfterEdit(value, value, nextCaret)
    },
    [display, onAfterEdit, value]
  )

  const onFocus = useCallback(
    (field: HTMLTextAreaElement) => {
      setFocused(true)
      syncSelection(field)
    },
    [syncSelection]
  )

  const onBlur = useCallback(() => {
    setFocused(false)
  }, [])

  return {
    display,
    caret: effectiveCaret,
    focused,
    completeMention,
    applyEdit,
    syncSelection,
    onFocus,
    onBlur
  }
}

/** Prefetch and report any unavailable bot-chat mention without touching the composer's watched bots. */
export function useQuestionAnswerChatMentionNotice(
  value: string,
  typedValue: boolean,
  chatPicker: NativeChatBotChatPicker | undefined
): NativeChatComposerNotice | null {
  const t = useTranslate()
  const chatMentions = useMemo(
    () => (typedValue ? [] : botMentionsAt(value).filter((mention) => mention.chatId)),
    [typedValue, value]
  )
  const prefetchBotId = chatMentions.map((mention) => mention.id).join('|')
  const prefetch = chatPicker?.prefetch
  useEffect(() => {
    if (!prefetch || !prefetchBotId) {
      return
    }
    for (const botId of new Set(prefetchBotId.split('|'))) {
      prefetch(botId)
    }
  }, [prefetch, prefetchBotId])
  if (!chatPicker || chatMentions.length === 0) {
    return null
  }
  for (const mention of chatMentions) {
    const pick = chatPicker.pick(mention.id, mention.chatId!)
    if (pick.state === 'unavailable') {
      return {
        key: 'bot-chat-unavailable',
        kind: 'error',
        text: typeof pick.why === 'string' ? pick.why : '',
        content: pick.why,
        ...(pick.retry
          ? {
              action: {
                label: t('components.native-chat.composer.retryChats', 'Retry'),
                onClick: pick.retry
              }
            }
          : {})
      }
    }
  }
  return null
}
