import {
  useCallback,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import { focusAtEnd, isEditableTarget } from '@/lib/text-input/focus/editable-target'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { BotItemQuickReply } from '../../../../../../shared/bots/items/bot-item-ask'
import {
  botItemReplyTargetKey,
  readBotItemExplicitReplyTargetId
} from '#shared/bots/items/bot-item-reply-target'
import { botItemReplyTargetDrafts } from '../comments/bot-item-comment-draft'

export function focusQuickReplyInView(node: HTMLElement | null | undefined): void {
  if (node) {
    focusAtEnd(node, { preventScroll: true })
    node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
}

/** Keeps an explicitly unskipped or navigated open question shown even when earlier lines wait. */
export function shownQuestionIndex(
  lines: readonly number[],
  picks: readonly unknown[],
  skipped: readonly number[],
  reopened: number | null,
  selected: number | null
): number | undefined {
  if (reopened !== null && lines.includes(reopened)) {
    return reopened
  }
  if (
    selected !== null &&
    lines.includes(selected) &&
    !picks[selected] &&
    !skipped.includes(selected)
  ) {
    return selected
  }
  return lines.find((index) => !picks[index] && !skipped.includes(index))
}

/** Moves the active line first so an empty comment box tracks the shown question. */
export function orderedOpenQuestionLines(
  lines: readonly number[],
  eligible: (index: number) => boolean,
  active: number | null
): number[] {
  const openLines = lines.filter(eligible)
  if (active === null || !openLines.includes(active)) {
    return openLines
  }
  return [active, ...openLines.filter((index) => index !== active)]
}

function parseAskLineIndex(askId: string, lineId: string | null): number | null {
  if (!askId || !lineId?.startsWith(`${askId}:`)) {
    return null
  }
  const raw = lineId.slice(askId.length + 1)
  const index = Number(raw)
  return Number.isInteger(index) && index >= 0 && String(index) === raw ? index : null
}

/** Tracks an unpicked open line navigated to separately from held-answer `reopened` state,
 *  restoring from the persisted explicit reply target so card and comment box survive remounts. */
export function useBotItemSelectedLine(
  boxScope: string,
  askId: string,
  lines: readonly number[],
  picks: readonly unknown[],
  skipped: readonly number[]
): [
  selected: number | null,
  selectLine: (index: number | null) => void,
  clearSelectedLine: (index: number) => void
] {
  const targetKey = botItemReplyTargetKey(boxScope)
  const subscribe = useCallback(
    (listener: () => void) => botItemReplyTargetDrafts.subscribe(targetKey, listener),
    [targetKey]
  )
  const explicitTargetId = useSyncExternalStore(subscribe, () =>
    readBotItemExplicitReplyTargetId(botItemReplyTargetDrafts, boxScope)
  )
  const persistedIndex = parseAskLineIndex(askId, explicitTargetId)
  const scopeKey = askId ? `${boxScope}:${askId}` : ''
  const [selectedAt, setSelectedAt] = useState<{ scopeKey: string; index: number | null } | null>(
    null
  )
  const candidate = selectedAt?.scopeKey === scopeKey ? selectedAt.index : persistedIndex
  const selected =
    candidate !== null &&
    lines.includes(candidate) &&
    !picks[candidate] &&
    !skipped.includes(candidate)
      ? candidate
      : null
  const selectLine = (index: number | null): void => {
    setSelectedAt(scopeKey ? { scopeKey, index } : null)
  }
  const clearSelectedLine = (index: number): void => {
    setSelectedAt((previous) => {
      const current = previous?.scopeKey === scopeKey ? previous.index : persistedIndex
      return current === index ? (scopeKey ? { scopeKey, index: null } : null) : previous
    })
  }
  return [selected, selectLine, clearSelectedLine]
}

/** Latest question before `shown` that is still open to edits and has a held pick or skip. */
export function previousReopenableQuestionIndex(
  shown: number | undefined,
  lines: readonly number[],
  picks: readonly unknown[],
  skipped: readonly number[]
): number | null {
  if (shown === undefined) {
    return null
  }
  for (let index = shown - 1; index >= 0; index -= 1) {
    if (lines.includes(index) && (Boolean(picks[index]) || skipped.includes(index))) {
      return index
    }
  }
  return null
}

/** Bare ArrowLeft on a quick-reply choice or Back button steps back without affecting editors. */
export function isBotItemStepBackKeyEvent(
  event: ReactKeyboardEvent<HTMLElement>,
  rows: HTMLElement | null,
  backButton: HTMLButtonElement | null
): boolean {
  if (
    event.key !== 'ArrowLeft' ||
    event.defaultPrevented ||
    event.repeat ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    isImeOwnedKeyboardEvent(event)
  ) {
    return false
  }
  const target = event.target
  if (
    !(target instanceof HTMLButtonElement) ||
    target.disabled ||
    target.closest('fieldset:disabled, [inert]')
  ) {
    return false
  }
  return (
    target === backButton ||
    (rows?.contains(target) === true && target.hasAttribute('data-bot-item-choice'))
  )
}

export function stepQuickReplyOptionFocus({
  event,
  isMac,
  optionButtons,
  otherField
}: {
  event: KeyboardEvent
  isMac: boolean
  optionButtons: readonly (HTMLButtonElement | null)[]
  otherField: HTMLTextAreaElement | null
}): boolean {
  const isArrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
  const isModOnly =
    !event.altKey &&
    !event.shiftKey &&
    (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
  if (!isArrow || !isModOnly || optionButtons.length === 0) {
    return false
  }
  if (isEditableTarget(event.target) && event.target !== otherField) {
    return false
  }
  const direction = event.key === 'ArrowDown' ? 1 : -1
  // On macOS, let native Cmd+Up/Down jump to start/end of non-empty text before stepping out.
  if (event.target === otherField && otherField && isMac && otherField.value.length > 0) {
    const atBoundary =
      direction < 0
        ? otherField.selectionStart === 0 && otherField.selectionEnd === 0
        : otherField.selectionStart === otherField.value.length &&
          otherField.selectionEnd === otherField.value.length
    if (!atBoundary) {
      return false
    }
  }
  const stops: (HTMLButtonElement | HTMLTextAreaElement)[] = []
  for (const button of optionButtons) {
    if (button && !button.disabled) {
      stops.push(button)
    }
  }
  if (otherField && !otherField.disabled) {
    stops.push(otherField)
  }
  const active = document.activeElement
  if (stops.length === 0 || (stops.length === 1 && stops[0] === active)) {
    return false
  }
  event.preventDefault()
  const currentIndex =
    active instanceof HTMLButtonElement || active instanceof HTMLTextAreaElement
      ? stops.indexOf(active)
      : -1
  const nextIndex =
    currentIndex === -1
      ? direction > 0
        ? 0
        : stops.length - 1
      : (currentIndex + direction + stops.length) % stops.length
  const target = stops[nextIndex]!
  if (target === otherField) {
    focusAtEnd(otherField, { preventScroll: true })
    otherField.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  } else {
    // Chromium leaves :focus-visible off after a modifier chord, so the row carries its own mark.
    target.dataset.chordFocus = ''
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  return true
}

export function useQuickReplyPaneKeys({
  rows,
  optionButtons,
  field,
  isMac,
  replies,
  onPick,
  onAnswerInBox
}: {
  rows: React.RefObject<HTMLDivElement | null>
  optionButtons: React.RefObject<(HTMLButtonElement | null)[]>
  field: React.RefObject<HTMLTextAreaElement | null>
  isMac: boolean
  replies: readonly BotItemQuickReply[]
  onPick: (reply: BotItemQuickReply) => void
  onAnswerInBox: (words: string) => void
}): void {
  const onPaneKey = useEffectEvent((event: KeyboardEvent): void => {
    const node = rows.current
    if (!node || event.defaultPrevented || isImeOwnedKeyboardEvent(event)) {
      return
    }
    const isNavCandidate =
      (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
      !event.altKey &&
      !event.shiftKey &&
      (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)
    const isDigitCandidate =
      !event.repeat &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey &&
      /^[1-9]$/.test(event.key)
    // Reject non-shortcut keys before DOM ancestor walks so ordinary typing does zero closest() work.
    if (!isNavCandidate && !isDigitCandidate) {
      return
    }
    if (node.closest('fieldset')?.disabled || node.closest('[inert]')) {
      return
    }
    if (isNavCandidate) {
      stepQuickReplyOptionFocus({
        event,
        isMac,
        optionButtons: optionButtons.current.slice(0, replies.length),
        otherField: field.current
      })
      return
    }
    if (isEditableTarget(event.target)) {
      return
    }
    const index = Number(event.key) - 1
    if (index < replies.length) {
      if (optionButtons.current[index]?.disabled) {
        return
      }
      event.preventDefault()
      onPick(replies[index]!)
    } else if (index === replies.length) {
      // Prevented, or the digit lands in the field it just focused.
      event.preventDefault()
      if (replies.length === 0) {
        onAnswerInBox('')
      } else {
        focusAtEnd(field.current)
      }
    }
  })

  useEffect(() => {
    const node = rows.current
    // Outside an item's pane (a demo), only keys from inside the rows count.
    const scope = node?.closest<HTMLElement>('[data-bot-item-pane]') ?? node
    if (!scope) {
      return
    }
    const listener = (event: KeyboardEvent): void => onPaneKey(event)
    scope.addEventListener('keydown', listener)
    return () => scope.removeEventListener('keydown', listener)
  }, [rows])
}
