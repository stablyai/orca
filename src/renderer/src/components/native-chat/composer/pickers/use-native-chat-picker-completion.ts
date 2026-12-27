import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { applyPickerSuggestion } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-triggers'
import {
  isNativeChatCommandPosition,
  isNativeChatPickedSkillDraft
} from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'
import { emitNativeChatPickerItemAccepted } from '@/lib/agent-session/telemetry/native-chat-telemetry'
import {
  applyNativeChatMention as applyMention,
  writeNativeChatComposerText,
  type NativeChatComposerInput
} from '../editor/native-chat-composer-input'
import { rememberCountedNativeChatToken } from '#shared/native-chat/input/composer/native-chat-picker-use-lookup'
import type { NativeChatPickerUseRecording } from './native-chat-picker-use-recording'
import { nativeChatFileMentionToken } from './native-chat-file-mention-token'

function readLiveDraft(
  textareaRef: RefObject<NativeChatComposerInput | null>,
  draft: string,
  caret: number
): [string, number] {
  const input = textareaRef.current
  return input ? [input.value, input.selectionStart ?? input.value.length] : [draft, caret]
}

function commitCompletion(args: {
  textareaRef: RefObject<NativeChatComposerInput | null>
  isComposing: () => boolean
  setDraft: (value: string) => void
  setCaret: Dispatch<SetStateAction<number>>
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  clearDismissed: () => void
  result: { draft: string; caret: number }
}): void {
  const {
    textareaRef,
    isComposing,
    setDraft,
    setCaret,
    setActiveSuggestion,
    clearDismissed,
    result
  } = args
  const textarea = textareaRef.current
  setDraft(result.draft)
  if (textarea && !isComposing()) {
    writeNativeChatComposerText(textarea, result.draft, result.caret)
  }
  setCaret(result.caret)
  setActiveSuggestion(0)
  clearDismissed()
}

/** Isolate picker completion callbacks from picker-state render closures to avoid retained closure chains across swaps. */
export function useNativeChatPickerCompletion(args: {
  agent: AgentType
  draftScopeKey: string
  capturePick: NativeChatPickerUseRecording['capturePick']
  terminalTabId: string
  draft: string
  caret: number
  autocomplete: ComposerAutocomplete
  disabledRef: RefObject<boolean>
  skillOriginRef: RefObject<string | null>
  onSkillOriginChange?: (skillOrigin: string | null) => void
  textareaRef: RefObject<NativeChatComposerInput | null>
  isComposing: () => boolean
  mentionNameMatches?: (query: string) => boolean
  setDraft: (value: string) => void
  setCaret: Dispatch<SetStateAction<number>>
  setActiveSuggestion: Dispatch<SetStateAction<number>>
  clearDismissed: () => void
}): {
  completeItem: (item: NativeChatPickerItem) => void
  completeMention: (path: string, token?: Parameters<typeof applyMention>[4], from?: number) => void
} {
  const {
    agent,
    draftScopeKey,
    capturePick,
    terminalTabId,
    draft,
    caret,
    autocomplete,
    disabledRef,
    skillOriginRef,
    onSkillOriginChange,
    textareaRef,
    isComposing,
    mentionNameMatches,
    setDraft,
    setCaret,
    setActiveSuggestion,
    clearDismissed
  } = args

  const completeItem = useCallback(
    (item: NativeChatPickerItem) => {
      if (
        disabledRef.current ||
        autocomplete.mode !== 'slash' ||
        (item.kind === 'skill' && item.unavailableReason)
      ) {
        return
      }
      const [text, at] = readLiveDraft(textareaRef, draft, caret)
      const result = applyPickerSuggestion(text, at, item)
      const use = result.insertedToken === '' ? null : capturePick(item)
      const from = result.caret - result.insertedToken.length - 1
      if (item.kind === 'skill' && textareaRef.current?.insertSkill) {
        textareaRef.current.insertSkill(from, result.replacedEnd, result.insertedToken, item.path)
      }
      commitCompletion({
        textareaRef,
        isComposing,
        setDraft,
        setCaret,
        setActiveSuggestion,
        clearDismissed,
        result
      })
      if (result.insertedToken !== '' && isNativeChatCommandPosition(result.draft, from)) {
        rememberCountedNativeChatToken(draftScopeKey, result.draft)
        const nextOrigin = item.kind === 'skill' ? result.insertedToken : null
        skillOriginRef.current = nextOrigin
        onSkillOriginChange?.(nextOrigin)
      } else if (
        skillOriginRef.current &&
        !isNativeChatPickedSkillDraft(skillOriginRef.current, result.draft)
      ) {
        skillOriginRef.current = null
        onSkillOriginChange?.(null)
      }
      emitNativeChatPickerItemAccepted({ agent, itemKind: item.kind })
      use?.record()
    },
    [
      agent,
      autocomplete,
      capturePick,
      caret,
      clearDismissed,
      disabledRef,
      draft,
      draftScopeKey,
      isComposing,
      setActiveSuggestion,
      setCaret,
      setDraft,
      skillOriginRef,
      onSkillOriginChange,
      textareaRef
    ]
  )

  const completeMention = useCallback(
    (path: string, token?: Parameters<typeof applyMention>[4], from?: number) => {
      if (!disabledRef.current && (from !== undefined || autocomplete.mode === 'mention')) {
        commitCompletion({
          textareaRef,
          isComposing,
          setDraft,
          setCaret,
          setActiveSuggestion,
          clearDismissed,
          result: applyMention(
            textareaRef.current,
            ...readLiveDraft(textareaRef, draft, caret),
            path,
            token ?? nativeChatFileMentionToken(terminalTabId, path),
            from,
            mentionNameMatches
          )
        })
      }
    },
    [
      autocomplete,
      caret,
      clearDismissed,
      disabledRef,
      draft,
      isComposing,
      mentionNameMatches,
      setActiveSuggestion,
      setCaret,
      setDraft,
      terminalTabId,
      textareaRef
    ]
  )

  return { completeItem, completeMention }
}
