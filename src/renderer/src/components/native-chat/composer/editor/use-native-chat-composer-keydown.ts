import { cancelNativeChatReplyFrom } from '../reply/native-chat-reply-target'
import {
  useCallback,
  useRef,
  type Dispatch,
  type KeyboardEvent,
  type KeyboardEventHandler,
  type RefObject,
  type SetStateAction
} from 'react'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { markdownKeyEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import {
  isNativeChatPrimaryModifier,
  matchesNativeChatAlternateShortcut,
  matchesNativeChatSendShortcut,
  nativeChatSendShortcut,
  type NativeChatSendShortcut
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import type { NativeChatMentionFiles } from '../pickers/use-native-chat-mention-files'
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
  /** Unset while Escape may not stop the turn; the Stop button still does. */
  interrupt?: (() => void) | undefined
  send: (intent?: NativeChatComposerSendIntent) => void
  /** Cmd/Ctrl+Shift+Enter steers the head queued card, whatever the composer holds. */
  steerHead?: (() => boolean) | undefined
  /** Cmd/Ctrl+Enter on an empty composer sends the head card now: in either follow-up mode, or when no turn runs (a stopped, paused queue). */
  chordSteersHead?: boolean
  /** What Cmd/Ctrl+Enter does for a typed draft, when it differs from plain Enter. */
  alternateSend?: NativeChatFollowUpBehavior | undefined
  /** Shared hold tracker from the chord preview hook. */
  chordHold?: NativeChatSteerChordHold
  /** Overrides the persisted send shortcut preference when set. */
  sendShortcut?: NativeChatSendShortcut
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  setDraft: Dispatch<SetStateAction<string>>
  setCaret: Dispatch<SetStateAction<number>>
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
  interrupt,
  send,
  steerHead,
  chordSteersHead = false,
  alternateSend,
  chordHold,
  sendShortcut,
  setActiveSuggestion,
  setDraft,
  setCaret
}: UseNativeChatComposerKeyDownArgs): KeyboardEventHandler<HTMLElement> {
  const configuredSendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const effectiveSendShortcut = sendShortcut ?? configuredSendShortcut
  // Read through a ref: the transcript changes on every streamed frame.
  const recallRef = useRef(recall)
  recallRef.current = recall
  return useCallback(
    (event) => {
      if (isComposing() || isImeOwnedKeyboardEvent(event)) {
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
      if (mentionKey?.(event, activeSuggestion)) {
        return
      }

      const mac = isMacPlatform()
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
        // Shift keeps its own meaning; only mod-enter mode lets Mod+Enter bypass an open picker to submit.
        const modSend =
          effectiveSendShortcut === 'mod-enter' &&
          event.key === 'Enter' &&
          !event.altKey &&
          isNativeChatPrimaryModifier(event, mac)
        const picks = (event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && !modSend
        if (picks && items.length > 0) {
          event.preventDefault()
          if (autocomplete.mode === 'mention') {
            const { files } = mentionFiles
            completeMention(files[Math.min(activeSuggestion, files.length - 1)])
            return
          }
          const item = autocomplete.items[activeSuggestion] ?? autocomplete.items[0]
          // Only dispatch a command at a dispatchable prompt position when plain Enter sends.
          if (
            effectiveSendShortcut === 'enter' &&
            event.key === 'Enter' &&
            item.kind === 'command' &&
            autocomplete.dispatchable
          ) {
            dispatchPickerCommand(item)
          } else {
            completePickerItem(item)
          }
          return
        }
        // Why: the files are still on their way, so Enter here is a pick that came early, not a send.
        if (
          picks &&
          autocomplete.mode === 'mention' &&
          mentionFiles.loading &&
          (event.key === 'Tab' || effectiveSendShortcut === 'enter')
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

      if (event.key === 'Escape') {
        event.preventDefault()
        // With no picker open, Esc first drops a reply the message box holds, then interrupts.
        if (!cancelNativeChatReplyFrom(event.target)) {
          interrupt?.()
        }
        return
      }
      // An open picker keeps Shift+Tab for focus and Enter for its own choice; active recall keeps ArrowDown.
      const recallingDown =
        event.key === 'ArrowDown' &&
        Boolean(recallRef.current && isNativeChatRecallActive(recallRef.current.position, draft))
      if (
        autocomplete.mode === 'none' &&
        !recallingDown &&
        applyMarkdownKey(event, inputRef?.current ?? null, effectiveSendShortcut === 'mod-enter')
      ) {
        event.preventDefault()
        return
      }
      const hasContent = draft.trim() !== '' || hasAttachments
      if (matchesNativeChatSendShortcut(event, effectiveSendShortcut, mac)) {
        event.preventDefault()
        if (!event.repeat) {
          send()
        }
        return
      }
      if (matchesNativeChatAlternateShortcut(event, effectiveSendShortcut, mac)) {
        event.preventDefault()
        const canAlternateSend =
          hasContent && (effectiveSendShortcut === 'enter' || alternateSend !== undefined)
        if (canAlternateSend) {
          if (!event.repeat) {
            // The other thing than the setting, for this one message.
            if (alternateSend === 'queue') {
              chordHold?.spend()
            }
            send({ alternate: true })
          }
        } else if (
          (!hasContent || effectiveSendShortcut === 'mod-enter') &&
          (chordSteersHead || (effectiveSendShortcut === 'mod-enter' && steerHead !== undefined)) &&
          !event.repeat &&
          !chordHold?.spent()
        ) {
          // Nothing of its own to steer, so the head card goes; skip if this hold just queued a draft.
          steerHead?.()
        }
        return
      }
      // Why before Shift+Enter: that adds a newline, and this chord leaves the draft alone.
      if (
        effectiveSendShortcut === 'enter' &&
        event.key === 'Enter' &&
        !event.altKey &&
        event.shiftKey &&
        isNativeChatPrimaryModifier(event, mac)
      ) {
        event.preventDefault()
        // A held chord would otherwise steer each card that becomes the head.
        if (!event.repeat) {
          steerHead?.()
        }
        return
      }
      const arrow = event.key === 'ArrowUp' || event.key === 'ArrowDown'
      // A modified arrow selects or jumps; attachments make the composer non-empty.
      const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey
      const recall = recallRef.current
      if (!arrow || !plain || hasAttachments || !recall) {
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
      interrupt,
      isComposing,
      mentionFiles,
      send,
      steerHead,
      chordSteersHead,
      alternateSend,
      chordHold,
      effectiveSendShortcut,
      setActiveSuggestion,
      setCaret,
      setDraft
    ]
  )
}

function applyMarkdownKey(
  event: KeyboardEvent<HTMLElement>,
  input: NativeChatComposerInput | null,
  enterBreaksLine: boolean
) {
  const { key, shiftKey } = event
  if (
    (key !== 'Enter' && key !== 'Tab' && key !== 'ArrowDown' && key !== 'ArrowRight') ||
    !input?.applyTextEdit ||
    input.disabled
  ) {
    return false
  }
  if (event.altKey || event.metaKey || event.ctrlKey) {
    return false
  }
  const edit = markdownKeyEdit(
    input.value,
    input.selectionStart,
    input.selectionEnd,
    key,
    shiftKey || (key === 'Enter' && enterBreaksLine)
  )
  return edit !== null && input.applyTextEdit(edit)
}
