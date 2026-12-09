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
import { markdownKeyEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { isMacPlatform } from '../../pane/routing/native-chat-shortcut'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  DEFAULT_NATIVE_CHAT_SEND_SHORTCUT,
  matchesNativeChatSendShortcut,
  nativeChatAlternateChordAvailable
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { NativeChatSendShortcut } from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type { NativeChatMentionFiles } from '../pickers/use-native-chat-mention-files'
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
  interrupt: (() => void) | undefined
  send: (intent?: NativeChatComposerSendIntent) => void
  /** Cmd/Ctrl+Shift+Enter steers the head queued card, whatever the composer holds. */
  steerHead?: (() => boolean) | undefined
  /** Cmd/Ctrl+Enter on an empty composer sends the head card now: where its other way is a steer, or no turn runs (a stopped, paused queue). */
  chordSteersHead?: boolean
  /** The configured send key; a chord send leaves bare Enter to the editor as a newline. */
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
  sendShortcut = DEFAULT_NATIVE_CHAT_SEND_SHORTCUT,
  setActiveSuggestion,
  setDraft,
  setCaret
}: UseNativeChatComposerKeyDownArgs): KeyboardEventHandler<HTMLElement> {
  // Read through a ref: the transcript changes on every streamed frame.
  const recallRef = useRef(recall)
  recallRef.current = recall
  return useCallback(
    (event) => {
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
      if (mentionKey?.(event, activeSuggestion)) {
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
        const picks = (event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey
        if (picks && items.length > 0) {
          event.preventDefault()
          if (autocomplete.mode === 'mention') {
            const { files } = mentionFiles
            completeMention(files[Math.min(activeSuggestion, files.length - 1)])
            return
          }
          const item = autocomplete.items[activeSuggestion] ?? autocomplete.items[0]
          // Only dispatch a command at a dispatchable prompt position; embedded tokens merely complete.
          if (event.key === 'Enter' && item.kind === 'command' && autocomplete.dispatchable) {
            dispatchPickerCommand(item)
          } else {
            completePickerItem(item)
          }
          return
        }
        // Why: the files are still on their way, so Enter here is a pick that came early, not a send.
        if (picks && autocomplete.mode === 'mention' && mentionFiles.loading) {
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
        applyMarkdownKey(event, inputRef?.current ?? null)
      ) {
        event.preventDefault()
        return
      }
      const modified = event.key === 'Enter' && (isMacPlatform() ? event.metaKey : event.ctrlKey)
      // Why before Shift+Enter: that adds a newline, and this chord leaves the draft alone.
      if (modified && event.shiftKey) {
        event.preventDefault()
        // A held chord would otherwise steer each card that becomes the head.
        if (!event.repeat) {
          steerHead?.()
        }
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        if (sendShortcut === 'enter') {
          event.preventDefault()
          if (!modified) {
            send()
          } else if (draft.trim() !== '' || hasAttachments) {
            // The other thing than the setting, for this one message.
            send({ alternate: true })
          } else if (chordSteersHead && !event.repeat) {
            // Nothing of its own to steer, so the head card goes; never where the chord means queue,
            // or a second press would steer the card the first one just queued.
            steerHead?.()
          }
          return
        }
        if (matchesNativeChatSendShortcut(event, sendShortcut, getShortcutPlatform())) {
          event.preventDefault()
          send()
          return
        }
        // Where the send key took Cmd/Ctrl+Enter, nothing is left to send the other way.
        if (nativeChatAlternateChordAvailable(sendShortcut) && modified && !event.altKey) {
          event.preventDefault()
          if (draft.trim() !== '' || hasAttachments) {
            send({ alternate: true })
          } else if (chordSteersHead && !event.repeat) {
            steerHead?.()
          }
          return
        }
        // Every other Enter goes to the editor, which makes it a newline.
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
      sendShortcut,
      setActiveSuggestion,
      setCaret,
      setDraft
    ]
  )
}

function applyMarkdownKey(
  event: KeyboardEvent<HTMLElement>,
  input: NativeChatComposerInput | null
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
  const edit = markdownKeyEdit(input.value, input.selectionStart, input.selectionEnd, key, shiftKey)
  return edit !== null && input.applyTextEdit(edit)
}
