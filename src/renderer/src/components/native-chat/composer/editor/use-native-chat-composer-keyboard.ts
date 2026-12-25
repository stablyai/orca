import { useCallback } from 'react'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import { useNativeChatPlanMode } from '../controls/NativeChatComposerPlanChip'
import { noteComposerKey } from '../../prompts/native-chat-prompt-card-draft-handoff'
import { handleNativeChatPlanModeShortcut } from './native-chat-plan-mode-shortcut'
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
  const editorKeyDownCapture = useLatestHandler((event: React.KeyboardEvent<HTMLDivElement>) => {
    noteComposerKey(event)
    if (imeEnterGesture.ownsKeyDown(event)) {
      return
    }
    const canTogglePlan =
      event.target instanceof HTMLElement &&
      event.target.matches('[data-native-chat-prompt-editor="true"]') &&
      agent === 'codex' &&
      !launchPrompt &&
      !editSession &&
      !goalMode?.active &&
      !disabled &&
      autocomplete.mode === 'none' &&
      !imeEnterGesture.isComposing()
    if (
      canTogglePlan &&
      planMode?.canToggle &&
      handleNativeChatPlanModeShortcut(event, planMode.toggle, getShortcutPlatform(), keybindings)
    ) {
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
  const acceptSuggestion = useLatestHandler(() => {
    insertNativeChatPromptSuggestion(
      placeholderSuggestion,
      textareaRef.current,
      imeEnterGesture.isComposing
    )
  })
  return {
    editorKeyDownCapture,
    acceptSuggestion,
    focusComposer,
    planMode,
    placeholderSuggestion,
    showsIdleHint,
    suggestion
  }
}
