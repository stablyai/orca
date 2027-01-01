import { useCallback, type Dispatch, type RefObject, type SetStateAction } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { ComposerAutocomplete } from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type {
  NativeChatPickerItem,
  NativeChatPickerSkill
} from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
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
import { nativeChatFileMentionToken } from './native-chat-file-mention-token'

function readLiveDraft(
  textareaRef: RefObject<NativeChatComposerInput | null>,
  draft: string,
  caret: number
): [string, number] {
  const input = textareaRef.current
  return input ? [input.value, input.selectionStart ?? input.value.length] : [draft, caret]
}

/** A skill's token starts a word, so it takes a space after one. */
export function skillTokenLead(text: string, at: number): '' | ' ' {
  return at > 0 && !/\s/u.test(text[at - 1]) ? ' ' : ''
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
  /** Puts `token` at the caret in place of any selection, as if typed; with `item`, as its pill. */
  insertSkillToken: (token: string, item?: NativeChatPickerSkill) => void
} {
  const {
    agent,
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

  const commitPick = useCallback(
    (item: NativeChatPickerItem, result: ReturnType<typeof applyPickerSuggestion>, lead = '') => {
      const from = result.caret - result.insertedToken.length - 1
      if (item.kind === 'skill' && textareaRef.current?.insertSkill) {
        textareaRef.current.insertSkill(
          from - lead.length,
          result.replacedEnd,
          result.insertedToken,
          item.path,
          lead
        )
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
    },
    [
      clearDismissed,
      isComposing,
      onSkillOriginChange,
      setActiveSuggestion,
      setCaret,
      setDraft,
      skillOriginRef,
      textareaRef
    ]
  )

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
      commitPick(item, applyPickerSuggestion(text, at, item))
      emitNativeChatPickerItemAccepted({ agent, itemKind: item.kind })
    },
    [agent, autocomplete, caret, commitPick, disabledRef, draft, textareaRef]
  )

  const insertSkillToken = useCallback(
    (token: string, item?: NativeChatPickerSkill) => {
      const [text, at] = readLiveDraft(textareaRef, draft, caret)
      const end = textareaRef.current?.selectionEnd ?? at
      const lead = skillTokenLead(text, at)
      const before = `${text.slice(0, at)}${lead}${token}`
      if (item) {
        const replacedEnd = end + (text[end] === ' ' ? 1 : 0)
        const next = `${before} ${text.slice(replacedEnd)}`
        commitPick(
          item,
          { draft: next, caret: before.length + 1, insertedToken: token, replacedEnd },
          lead
        )
        return
      }
      const after = text.slice(end)
      commitCompletion({
        textareaRef,
        isComposing,
        setDraft,
        setCaret,
        setActiveSuggestion,
        clearDismissed,
        // The caret stays on the name, which opens the menu on it.
        result: { draft: `${before}${/^\S/u.test(after) ? ' ' : ''}${after}`, caret: before.length }
      })
    },
    [
      caret,
      clearDismissed,
      commitPick,
      draft,
      isComposing,
      setActiveSuggestion,
      setCaret,
      setDraft,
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

  return { completeItem, completeMention, insertSkillToken }
}
