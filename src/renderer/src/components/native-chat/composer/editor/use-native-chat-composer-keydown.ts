import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { KeyboardDoubleTapReader } from '@/hooks/app-commands/keyboard-double-tap-reader'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { cancelNativeChatReplyFrom } from '@/store/native-chat/replies/native-chat-reply-target'
import {
  useCallback,
  useRef,
  type Dispatch,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type RefObject,
  type SetStateAction
} from 'react'
import { markdownKeyEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { isMacPlatform } from '@/lib/keyboard/native-chat-shortcut'
import type { NativeChatMentionFiles } from '../pickers/use-native-chat-mention-files'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  nativeChatEnterAction,
  nativeChatSendShortcut
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import type { NativeChatSteerChordHold } from '../../../../../../shared/native-chat/input/composer/use-native-chat-steer-chord-preview'
import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import {
  isNativeChatRecallActive,
  nativeChatSentPrompts,
  stepNativeChatPromptRecall,
  type NativeChatComposerRecall
} from '../../drafts/native-chat-sent-prompt-history'

export type UseNativeChatComposerKeyDownArgs = {
  inputRef?: RefObject<NativeChatComposerInput | null>
  autocomplete: ComposerAutocomplete
  mentionFiles: NativeChatMentionFiles
  completeMention: (path: string) => void
  /** The `@` list's own keys first (a bot's chats, a pill's chat list); true when it took the key. */
  mentionKey?: (event: KeyboardEvent<HTMLElement>, activeSuggestion: number) => boolean
  activeSuggestion: number
  draft: string
  /** Image chips count as composer content, like typed text. */
  hasAttachments?: boolean
  recall?: NativeChatComposerRecall | undefined
  isComposing: () => boolean
  completePickerItem: (item: NativeChatPickerItem) => void
  dispatchPickerCommand: (item: Extract<NativeChatPickerItem, { kind: 'command' }>) => void
  dismissPicker: (triggerKey: string) => void
  stopGesture?: KeyboardDoubleTapReader | null
  cancelEdit?: (() => void) | undefined
  /** Unset while shortcuts may not stop the turn; the Stop button still does. */
  interrupt: (() => void) | undefined
  send: (intent?: NativeChatComposerSendIntent) => void
  /** Cmd/Ctrl+Shift+Enter steers the head queued card, whatever the composer holds. */
  steerHead?: (() => boolean) | undefined
  /** Up in an empty composer opens the newest queued card's editor; false when there is none. */
  editNewestQueued?: (() => boolean) | undefined
  /** The alternate chord on an empty composer sends the head card now: in either follow-up mode, or when no turn runs (a stopped, paused queue). */
  chordSteersHead?: boolean
  /** What the alternate chord does for a typed draft, when it differs from a plain send. */
  alternateSend?: NativeChatFollowUpBehavior | undefined
  /** Set where the box is a page's, not a chat's: Escape goes to the page, and either send chord sends. */
  onPageEscape?: () => void
  /** Shared hold tracker from the chord preview hook. */
  chordHold?: NativeChatSteerChordHold
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  setDraft: Dispatch<SetStateAction<string>>
  setCaret: Dispatch<SetStateAction<number>>
}

// A page owns Escape. In a chat it dismisses the reply before it can stop a turn or cancel an edit.
function handleEscapeOrStop(
  event: KeyboardEvent<HTMLElement>,
  onPageEscape: UseNativeChatComposerKeyDownArgs['onPageEscape'],
  stop: UseNativeChatComposerKeyDownArgs['interrupt'],
  cancelEdit: UseNativeChatComposerKeyDownArgs['cancelEdit']
): boolean {
  const escape = event.key === 'Escape'
  if (!escape && !stop) {
    return false
  }
  event.preventDefault()
  if (onPageEscape) {
    onPageEscape()
  } else if (escape && cancelNativeChatReplyFrom(event.target)) {
    return true
  } else if (stop) {
    event.stopPropagation()
    if (!event.repeat) {
      stop()
    }
  } else {
    cancelEdit?.()
  }
  return true
}

export function useNativeChatComposerKeyDown({
  inputRef,
  autocomplete,
  mentionFiles,
  completeMention,
  mentionKey,
  activeSuggestion,
  draft,
  hasAttachments = false,
  recall,
  isComposing,
  completePickerItem,
  dispatchPickerCommand,
  dismissPicker,
  stopGesture,
  cancelEdit,
  interrupt,
  send,
  steerHead,
  editNewestQueued,
  chordSteersHead = false,
  alternateSend,
  onPageEscape,
  chordHold,
  setActiveSuggestion,
  setDraft,
  setCaret
}: UseNativeChatComposerKeyDownArgs): KeyboardEventHandler<HTMLElement> {
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const keybindings = useAppStoreKey('keybindings')
  // Read through a ref: the transcript changes on every streamed frame.
  const recallRef = useRef(recall)
  recallRef.current = recall
  return useCallback(
    (event) => {
      const gesture = stopGesture?.readKeyDown(event.nativeEvent)
      if (isComposing() || event.nativeEvent.isComposing || event.keyCode === 229) {
        // IME Enter commits composition; never pick a suggestion or submit a partial draft.
        if (event.key === 'Enter') {
          event.preventDefault()
        }
        return
      }
      // An open layer that keeps focus here, like the context card, already spent this Escape closing
      // itself; a layer around the composer (a launch panel) leaves an open picker to take it.
      if (event.key === 'Escape' && event.defaultPrevented && autocomplete.mode === 'none') {
        return
      }
      const enter = nativeChatEnterAction(event, sendShortcut, isMacPlatform())
      const enterAddsLine = sendShortcut !== 'enter'
      // Where Enter adds a line, the send chords skip an open list and line edits; plain Enter still picks.
      const isSendChord = enterAddsLine && (enter === 'send' || enter === 'alternate')
      const skipsPicker = isSendChord || (enter === 'newline' && event.altKey)
      if (!skipsPicker && mentionKey?.(event, activeSuggestion)) {
        return
      }

      if (autocomplete.mode !== 'none') {
        const items = autocomplete.mode === 'slash' ? autocomplete.items : mentionFiles.files
        if (event.key === 'ArrowDown' && items.length > 0) {
          event.preventDefault()
          setActiveSuggestion((index) => (index + 1) % items.length)
          return
        }
        if (event.key === 'ArrowUp' && items.length > 0) {
          event.preventDefault()
          setActiveSuggestion((index) => (index - 1 + items.length) % items.length)
          return
        }
        // Shift keeps its own meaning: a newline for Enter, focus back for Tab.
        const picks =
          (event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !skipsPicker
        const item =
          autocomplete.mode === 'slash'
            ? (autocomplete.items[activeSuggestion] ?? autocomplete.items[0])
            : undefined
        // Only dispatch a command at a dispatchable prompt position; embedded tokens merely complete.
        if (
          (enter === 'send' || enter === 'alternate') &&
          item?.kind === 'command' &&
          autocomplete.mode === 'slash' &&
          autocomplete.dispatchable
        ) {
          event.preventDefault()
          const pick = item.insertOnPick ? completePickerItem : dispatchPickerCommand
          pick(item)
          return
        }
        if (picks && items.length > 0) {
          event.preventDefault()
          if (autocomplete.mode === 'mention') {
            const { files } = mentionFiles
            completeMention(files[Math.min(activeSuggestion, files.length - 1)])
            return
          }
          if (item) {
            completePickerItem(item)
          }
          return
        }
        // Why: the files are still on their way, so Enter here is a pick that came early, not a send.
        if (
          picks &&
          autocomplete.mode === 'mention' &&
          mentionFiles.loading &&
          enter !== 'newline'
        ) {
          event.preventDefault()
          return
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          dismissPicker(autocomplete.triggerKey)
          return
        }
      }

      const stop =
        interrupt &&
        !onPageEscape &&
        !event.defaultPrevented &&
        (event.key === 'Escape' || keybindings['chat.stop'] !== undefined) &&
        keybindingMatchesAction(
          'chat.stop',
          gesture ? { doubleTapModifier: gesture.modifier } : event.nativeEvent,
          getShortcutPlatform(),
          keybindings
        )
          ? interrupt
          : undefined
      if (handleEscapeOrStop(event, onPageEscape, stop, cancelEdit)) {
        return
      }
      // An open picker keeps Shift+Tab for focus and Enter for its own choice; active recall keeps ArrowDown.
      const recallingDown =
        event.key === 'ArrowDown' &&
        Boolean(recallRef.current && isNativeChatRecallActive(recallRef.current.position, draft))
      if (
        autocomplete.mode === 'none' &&
        !recallingDown &&
        !isSendChord &&
        applyMarkdownKey(event, inputRef?.current ?? null, enterAddsLine)
      ) {
        event.preventDefault()
        return
      }
      if (enter === 'steer-head') {
        event.preventDefault()
        // A held chord would otherwise steer each card that becomes the head.
        if (!event.repeat) {
          steerHead?.()
        }
        return
      }
      if (enter === 'send' || enter === 'alternate') {
        event.preventDefault()
        // Focus can land here with Enter still held from the button it pressed; only a new press sends.
        if (event.repeat) {
          return
        }
        if (enter === 'send' || onPageEscape) {
          send()
        } else if (draft.trim() !== '' || hasAttachments) {
          // The other thing than the setting, for this one message.
          if (alternateSend === 'queue') {
            chordHold?.spend()
          }
          send({ alternate: true })
        } else if (chordSteersHead && !chordHold?.spent()) {
          // Nothing of its own to steer, so the head card goes; skip if this hold just queued a draft.
          steerHead?.()
        }
        return
      }
      const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
      // A modified arrow selects or jumps; attachments make the composer non-empty.
      const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
      if (!arrow || !plain || hasAttachments) {
        return
      }
      if (event.key === 'ArrowUp' && draft === '' && editNewestQueued?.()) {
        event.preventDefault()
        return
      }
      const recall = recallRef.current
      if (!recall) {
        return
      }
      const recalling = isNativeChatRecallActive(recall.position, draft)
      // Checked before the layout read and the prompt scan: a typed draft never recalls.
      if (!recalling && (event.key === 'ArrowDown' || draft !== '')) {
        return
      }
      if (!recall.isCaretOnVisualEdge(event.key === 'ArrowUp' ? 'start' : 'end')) {
        return
      }
      const step = stepNativeChatPromptRecall({
        direction: event.key === 'ArrowUp' ? 'back' : 'forward',
        prompts: nativeChatSentPrompts(recall.source),
        position: recall.position,
        draft
      })
      if (step) {
        event.preventDefault()
        recall.setPosition(step.position)
        setDraft(step.draft)
        setCaret(step.draft.length)
        recall.show(step.draft)
      }
    },
    [
      activeSuggestion,
      autocomplete,
      completeMention,
      mentionKey,
      completePickerItem,
      dismissPicker,
      dispatchPickerCommand,
      draft,
      hasAttachments,
      inputRef,
      stopGesture,
      cancelEdit,
      interrupt,
      keybindings,
      isComposing,
      mentionFiles,
      send,
      sendShortcut,
      steerHead,
      editNewestQueued,
      chordSteersHead,
      alternateSend,
      onPageEscape,
      chordHold,
      setActiveSuggestion,
      setCaret,
      setDraft
    ]
  )
}

function applyMarkdownKey(
  event: KeyboardEvent<HTMLElement>,
  input: NativeChatComposerInput | null,
  enterAddsLine: boolean
) {
  const { key, shiftKey, altKey } = event
  if (
    (key !== 'Enter' && key !== 'Tab' && key !== 'ArrowDown' && key !== 'ArrowRight') ||
    !input?.applyTextEdit ||
    input.disabled
  ) {
    return false
  }
  if ((altKey && key !== 'Enter') || event.metaKey || event.ctrlKey) {
    return false
  }
  const addsLine = shiftKey || (key === 'Enter' && (enterAddsLine || altKey))
  const edit = markdownKeyEdit(input.value, input.selectionStart, input.selectionEnd, key, addsLine)
  return edit !== null && input.applyTextEdit(edit)
}
