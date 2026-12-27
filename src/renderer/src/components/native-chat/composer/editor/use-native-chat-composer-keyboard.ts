import { useCallback } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import { useNativeChatPlanMode } from '../controls/NativeChatComposerPlanChip'
import { noteComposerKey } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import {
  handleNativeChatPlanModeShortcut,
  isNativeChatPlanModeShortcutTarget
} from './native-chat-plan-mode-shortcut'
import {
  acceptNativeChatPromptSuggestion,
  insertNativeChatPromptSuggestion
} from './native-chat-prompt-suggestion-accept'

type ComposerKeyboardInputs = Pick<
  NativeChatComposerFieldProps,
  | 'agent'
  | 'autocomplete'
  | 'disabled'
  | 'editSession'
  | 'goalMode'
  | 'idleHint'
  | 'imeEnterGesture'
  | 'launchPrompt'
  | 'onKeyDown'
  | 'placeholderHint'
  | 'promptSuggestion'
  | 'sessionOptionsSnapshot'
  | 'sessionOptionsSurface'
  | 'textareaRef'
>

export function useNativeChatComposerKeyboard({
  agent,
  autocomplete,
  disabled,
  editSession,
  goalMode,
  idleHint,
  imeEnterGesture,
  launchPrompt,
  onKeyDown,
  placeholderHint,
  promptSuggestion,
  sessionOptionsSnapshot,
  sessionOptionsSurface,
  textareaRef
}: ComposerKeyboardInputs) {
  // An open picker takes Tab first; another mode's hint outranks the suggestion.
  const suggestion = autocomplete.mode === 'none' ? promptSuggestion : undefined
  const placeholderSuggestion =
    !launchPrompt && !editSession && !goalMode?.active && placeholderHint == null && !disabled
      ? suggestion
      : undefined
  // A disabled box already dims to half, so its hint keeps the faint tone.
  const showsIdleHint =
    idleHint != null &&
    !disabled &&
    !launchPrompt &&
    !editSession &&
    !goalMode?.active &&
    placeholderHint == null &&
    suggestion == null
  // Stable so the memoized option pickers keep their identity.
  const focusComposer = useCallback(() => textareaRef.current?.focus(), [textareaRef])
  const planMode = useNativeChatPlanMode({
    surface: sessionOptionsSurface,
    snapshot: sessionOptionsSnapshot,
    focusComposer
  })
  const keybindings = useAppStoreKey('keybindings')
  const tryTogglePlan = (event: React.KeyboardEvent<HTMLDivElement>): boolean => {
    const canTogglePlan =
      isNativeChatPlanModeShortcutTarget(event.target) &&
      agent === 'codex' &&
      !launchPrompt &&
      !editSession &&
      !goalMode?.active &&
      !disabled &&
      autocomplete.mode === 'none' &&
      !imeEnterGesture.isComposing()
    return Boolean(
      canTogglePlan &&
      planMode?.canToggle &&
      handleNativeChatPlanModeShortcut(event, planMode.toggle, getShortcutPlatform(), keybindings)
    )
  }
  const editorKeyDownCapture = useLatestHandler((event: React.KeyboardEvent<HTMLDivElement>) => {
    noteComposerKey(event)
    if (imeEnterGesture.ownsKeyDown(event) || tryTogglePlan(event)) {
      return
    }
    if (
      !acceptNativeChatPromptSuggestion(
        event,
        placeholderSuggestion,
        textareaRef.current,
        imeEnterGesture.isComposing
      )
    ) {
      onKeyDown(event)
    }
  })
  // Tiptap node views are portals: their React events may skip EditorContent. Capture only
  // the Plan chord from inline editor descendants at the shared wrapper; leave other keys alone.
  const inlinePlanKeyDownCapture = useLatestHandler(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (
        event.target instanceof Element &&
        event.currentTarget.contains(event.target) &&
        !event.target.matches('[data-native-chat-prompt-editor="true"]') &&
        !imeEnterGesture.ownsKeyDown(event)
      ) {
        tryTogglePlan(event)
      }
    }
  )
  const acceptSuggestion = useLatestHandler(() => {
    insertNativeChatPromptSuggestion(
      placeholderSuggestion,
      textareaRef.current,
      imeEnterGesture.isComposing
    )
  })
  return {
    editorKeyDownCapture,
    inlinePlanKeyDownCapture,
    acceptSuggestion,
    focusComposer,
    planMode,
    placeholderSuggestion,
    showsIdleHint,
    suggestion
  }
}
