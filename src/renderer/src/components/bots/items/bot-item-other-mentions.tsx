// `@` in a Needs you Other… field, as in the item's comment box: the comment pickers over a
// plain textarea, scoped to the item's bot room, so a pick writes the same structured token
// (`[Bot: <name>](bot:<id>)`) into the draft and the answer goes as the words typed.
import { createContext, useCallback, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Bot } from '../../../../../shared/bot-types'
import type { ComposerAutocomplete } from '../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import type { NativeChatMentionFiles } from '../../native-chat/composer/pickers/use-native-chat-mention-files'
import { NativeChatComposerRoomProvider } from '../../native-chat/NativeChatComposerRoomProvider'
import { useBotItemCommentPickers } from './bot-item-comment-pickers'

const NO_NOTICES: readonly never[] = []
const NO_NOTICE = (): void => {}

export type BotItemOtherMentions = {
  autocomplete: ComposerAutocomplete
  listed: NativeChatMentionFiles
  activeIndex: number
  activeOptionId: string | undefined
  listboxId: string
  chooseMention: (value: string) => void
  hoverMention: (index: number) => void
  /** True when the `@` list took the key (navigate, pick, dismiss), so the field must not submit. */
  keyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => boolean
  recordCaret: (text: string, at: number) => void
  composition: (composing: boolean) => void
}

/** The Other… field's picker and textarea ref, for the rows under BotItemOtherMentions. */
export const BotItemOtherMentionsContext = createContext<{
  mentions: BotItemOtherMentions
  fieldRef: RefObject<HTMLTextAreaElement | null>
} | null>(null)

/** What an Other… field `@` reads: the picker's menu props and keys, over its own textarea. */
export function BotItemOtherMentions({
  bot,
  scopeKey,
  other,
  setOther,
  children
}: {
  bot: Bot
  scopeKey: string
  other: string
  setOther: (words: string) => void
  children: ReactNode
}): React.JSX.Element {
  const fieldRef = useRef<HTMLTextAreaElement | null>(null)
  const composingRef = useRef(false)
  const [caret, setCaret] = useState(other.length)
  const [activeSuggestion, setActiveSuggestion] = useState(0)
  const isComposing = useCallback(() => composingRef.current, [])
  const { picker, mentions } = useBotItemCommentPickers({
    bot,
    scopeKey,
    // Other accepts bot mentions. Files belong in the comment box via Shift+Enter.
    worktreeId: undefined,
    draft: other,
    caret,
    notices: NO_NOTICES,
    setNotice: NO_NOTICE,
    isComposing,
    input: fieldRef,
    setDraft: setOther,
    setCaret,
    setActiveSuggestion
  })

  const files = mentions.listed.files
  const activeIndex = Math.min(
    mentions.activeIndex ?? activeSuggestion,
    Math.max(0, files.length - 1)
  )
  const keyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (composingRef.current || isImeOwnedKeyboardEvent(event)) {
      return false
    }
    if (event.key === 'Enter' && (event.altKey || event.shiftKey)) {
      return false
    }
    if (mentions.handleKey(event, activeIndex)) {
      return true
    }
    const autocomplete = mentions.autocomplete
    if (autocomplete.mode !== 'mention') {
      return false
    }
    const plainArrow =
      (event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.shiftKey
    if (plainArrow) {
      if (files.length === 0) {
        return false
      }
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      picker.navigateSuggestion((activeIndex + delta + files.length) % files.length)
      return true
    }
    if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !event.altKey) {
      if (files.length === 0) {
        if (event.key === 'Tab') {
          return false
        }
        if (mentions.listed.loading) {
          event.preventDefault()
          return true
        }
        picker.dismiss(autocomplete.triggerKey)
        return false
      }
      event.preventDefault()
      mentions.chooseMention(files[activeIndex]!)
      return true
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      picker.dismiss(autocomplete.triggerKey)
      return true
    }
    return false
  }

  const otherMentions: BotItemOtherMentions = {
    // Only `@` here: a `/` skill pick would answer as bare words, with no skill payload to carry it.
    autocomplete:
      mentions.autocomplete.mode === 'mention' ? mentions.autocomplete : { mode: 'none' },
    listed: mentions.listed,
    activeIndex,
    activeOptionId:
      mentions.autocomplete.mode === 'mention' && files.length > 0
        ? `${picker.listboxId}-option-${activeIndex}`
        : undefined,
    listboxId: picker.listboxId,
    chooseMention: mentions.chooseMention,
    hoverMention: picker.navigateSuggestion,
    keyDown,
    recordCaret: (text, at) => {
      if (text !== other) {
        setActiveSuggestion(0)
      }
      setCaret(at)
      picker.handleDraftOrCaretChange(text, at)
    },
    composition: (composing) => {
      composingRef.current = composing
    }
  }

  return (
    <NativeChatComposerRoomProvider mentions={mentions}>
      {/* oxlint-disable-next-line react/jsx-no-constructed-context-values -- Why: the picker's state rebuilds each keystroke and the rows read it fresh, as the comment box's editor does. */}
      <BotItemOtherMentionsContext.Provider value={{ mentions: otherMentions, fieldRef }}>
        {children}
      </BotItemOtherMentionsContext.Provider>
    </NativeChatComposerRoomProvider>
  )
}
