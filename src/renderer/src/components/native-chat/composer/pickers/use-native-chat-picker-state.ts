import { useNativeChatPickerContext } from './use-native-chat-picker-context'
import type {
  applyNativeChatMention as applyMention,
  NativeChatComposerInput
} from '../editor/native-chat-composer-input'
import { useNativeChatPickerCompletion } from './use-native-chat-picker-completion'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { getNativeChatAgentProfile } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'

import {
  deriveComposerAutocomplete,
  editReplacesTriggerToken,
  isSkillPickerTriggered,
  type ComposerAutocomplete
} from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type {
  NativeChatSendClassification,
  NativeChatSessionSkill,
  SlashCommandSuggestion
} from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import type { NativeChatPickerMostUsed } from '#shared/native-chat/input/composer/native-chat-picker-top-section'
import {
  LEADING_SLASH_TRIGGER,
  MID_PROMPT_SLASH_TRIGGER
} from '#shared/native-chat/input/composer/native-chat-picker-triggers'
import { forgetEditedNativeChatToken } from '#shared/native-chat/input/composer/native-chat-picker-use-lookup'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { nativeChatPickerCommands } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { setNativeChatComposerDraftSkillOrigin } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  isLiveNativeChatSkillOrigin,
  resolveNativeChatSkillOrigin
} from './native-chat-picked-skill-origin'
import { useNativeChatSkills } from './use-native-chat-skills'
import { useNativeChatSendClassification } from './use-native-chat-send-classification'
import { useNativeChatPreferredSuggestion } from './use-native-chat-preferred-suggestion'
import { useNativeChatPickerMostUsed } from './use-native-chat-picker-most-used'
import {
  useNativeChatPickerUseRecording,
  type NativeChatPickerUseRecording
} from './native-chat-picker-use-recording'
import { useNativeChatPickerDismissal } from './use-native-chat-picker-dismissal'

export type NativeChatPickerState = NativeChatPickerUseRecording & {
  autocomplete: ComposerAutocomplete
  listboxId: string
  retrySkills: () => void
  classifySend: (draft: string) => NativeChatSendClassification
  /** Same answer as classifySend, with no telemetry. */
  peekSendClassification: (draft: string) => NativeChatSendClassification
  clearSkillOrigin: () => void
  /** The draft still leads with the skill the user picked from the menu. */
  isPickedSkill: (draft: string) => boolean
  completeItem: (item: NativeChatPickerItem) => void
  /** `token` replaces the file-reference form, e.g. a room's `@Name`; with `from`, it replaces
   *  `from` to the caret wherever the menu is (a bot's chats filter on text with spaces). */
  completeMention: (path: string, token?: Parameters<typeof applyMention>[4], from?: number) => void
  dismiss: (triggerKey: string) => void
  handleDraftOrCaretChange: (value: string, caret: number) => void
  /** Arrow-key highlight moves; a catalog refresh keeps the row they land on until the next edit. */
  navigateSuggestion: Dispatch<SetStateAction<number>>
}

export function useNativeChatPickerState(args: {
  agent: AgentType
  terminalTabId: string
  /** A launch panel's workspace, whose skills it lists before any tab exists. */
  launchWorktreeId?: string
  draftScopeKey: string
  draft: string
  caret: number
  agentCommands: readonly SlashCommandSuggestion[]
  /** A message recalled from history is resent or walked past, not completed, until it is edited. */
  recalledFromHistory: boolean
  disabled: boolean
  isComposing: () => boolean
  /** Skill names the running session reports; undefined keeps the host disk scan. */
  commandAvailable?: (name: string) => boolean
  sessionSkills?: readonly NativeChatSessionSkill[]
  /** False keeps a listed row out of the Top section, e.g. one that is not ready yet. */
  canUse?: NativeChatPickerMostUsed['canUse']
  /** A room's `@` query may hold spaces while this says a pickable member's name still matches. */
  mentionNameMatches?: (query: string) => boolean
  /** Refresh host catalogs on every / or $ menu opening, even in resting chats. */
  onPickerOpened?: () => void
  onPickerDemand?: (open: boolean) => void
  skillsChecking?: boolean
  /** False in queued-message edit sessions so edits never write into a persisted draft's skill origin. */
  persistSkillOrigin?: boolean
  textareaRef: RefObject<NativeChatComposerInput | null>
  setDraft: (value: string) => void
  setCaret: Dispatch<SetStateAction<number>>
  setActiveSuggestion: Dispatch<SetStateAction<number>>
}): NativeChatPickerState {
  const {
    agent,
    terminalTabId,
    launchWorktreeId,
    draftScopeKey,
    draft,
    caret,
    agentCommands,
    recalledFromHistory,
    disabled,
    isComposing,
    sessionSkills,
    commandAvailable,
    canUse,
    mentionNameMatches,
    onPickerOpened,
    onPickerDemand,
    skillsChecking = false,
    persistSkillOrigin = true,
    textareaRef,
    setDraft,
    setCaret,
    setActiveSuggestion
  } = args
  const profile = useMemo(() => getNativeChatAgentProfile(agent), [agent])
  const disabledRef = useRef(disabled)
  useLayoutEffect(() => {
    disabledRef.current = disabled
  }, [disabled])
  const before = draft.slice(0, caret)
  const skillPickerTriggered = !disabled && isSkillPickerTriggered(before, profile)
  const mostUsed = useNativeChatPickerMostUsed({
    menuTriggered:
      !disabled &&
      !recalledFromHistory &&
      (skillPickerTriggered ||
        LEADING_SLASH_TRIGGER.test(before) ||
        MID_PROMPT_SLASH_TRIGGER.test(before)),
    terminalTabId,
    launchWorktreeId,
    canUse
  })
  const discovery = useNativeChatSkills(
    agent,
    terminalTabId,
    skillPickerTriggered,
    launchWorktreeId
  )
  const pickerCommands = useMemo(
    () => nativeChatPickerCommands(agent, agentCommands, discovery.skills),
    [agent, agentCommands, discovery.skills]
  )
  const listboxId = `native-chat-picker-${useId().replaceAll(':', '')}`
  const dismissalContext = `${draftScopeKey}:${agent}`
  const {
    dismissed,
    dismiss,
    clear: clearDismissed,
    handleMentionChange
  } = useNativeChatPickerDismissal(dismissalContext, textareaRef)
  const skillOriginRef = useRef<string | null>(null)
  useNativeChatPickerContext(dismissalContext, () => {
    skillOriginRef.current = null
  })
  const lastOpenKeyRef = useRef<string | null>(null)
  const derivedAutocomplete = useMemo<ComposerAutocomplete>(
    () =>
      recalledFromHistory || disabled
        ? { mode: 'none' }
        : deriveComposerAutocomplete(
            draft,
            caret,
            pickerCommands,
            discovery.skills,
            profile,
            discovery,
            dismissed?.context === dismissalContext ? dismissed.triggerKey : null,
            sessionSkills,
            commandAvailable,
            mentionNameMatches,
            mostUsed
          ),
    [
      caret,
      commandAvailable,
      disabled,
      discovery,
      dismissalContext,
      dismissed,
      draft,
      mentionNameMatches,
      mostUsed,
      pickerCommands,
      profile,
      recalledFromHistory,
      sessionSkills
    ]
  )
  const autocomplete = useMemo(
    () =>
      skillsChecking && derivedAutocomplete.mode === 'slash'
        ? { ...derivedAutocomplete, skillsChecking }
        : derivedAutocomplete,
    [derivedAutocomplete, skillsChecking]
  )
  const navigateSuggestion = useNativeChatPreferredSuggestion(
    autocomplete,
    draft,
    caret,
    setActiveSuggestion,
    mostUsed !== undefined
  )

  useEffect(() => {
    if (autocomplete.mode !== 'slash') {
      lastOpenKeyRef.current = null
      return
    }
    const openKey = `${dismissalContext}:${autocomplete.triggerKey}`
    if (lastOpenKeyRef.current !== openKey) {
      lastOpenKeyRef.current = openKey
      onPickerOpened?.()
    }
  }, [agent, autocomplete, dismissalContext, onPickerOpened])

  const menuOpen = autocomplete.mode === 'slash'
  useEffect(() => {
    onPickerDemand?.(menuOpen)
    return () => onPickerDemand?.(false)
  }, [dismissalContext, menuOpen, onPickerDemand])

  const onSkillOriginChange = useCallback(
    (origin: string | null) => {
      if (persistSkillOrigin) {
        setNativeChatComposerDraftSkillOrigin(draftScopeKey, origin ?? undefined)
      }
    },
    [draftScopeKey, persistSkillOrigin]
  )

  const { capturePick, captureTypedUse } = useNativeChatPickerUseRecording({
    agent,
    agentCommands,
    sessionSkills,
    commandAvailable,
    terminalTabId,
    launchWorktreeId,
    draftScopeKey,
    resolveSkills: discovery.resolveSkills
  })

  const { completeItem, completeMention } = useNativeChatPickerCompletion({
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
  })

  const handleDraftOrCaretChange = useCallback(
    (value: string, nextCaret: number) => {
      forgetEditedNativeChatToken(draftScopeKey, value)
      if (
        skillOriginRef.current &&
        !isLiveNativeChatSkillOrigin(draftScopeKey, value, skillOriginRef.current)
      ) {
        skillOriginRef.current = null
      }
      if (!dismissed || dismissed.context !== dismissalContext) {
        return
      }
      if (handleMentionChange(value, dismissed.triggerKey)) {
        return
      }
      // Whole-token replacement starts a new trigger even at the same position (select-all/paste).
      if (editReplacesTriggerToken(draft, value, dismissed.triggerKey)) {
        clearDismissed()
        return
      }
      const next = deriveComposerAutocomplete(
        value,
        nextCaret,
        pickerCommands,
        discovery.skills,
        profile,
        discovery,
        null,
        sessionSkills,
        commandAvailable,
        mentionNameMatches
      )
      if (next.mode === 'none' || next.triggerKey !== dismissed.triggerKey) {
        clearDismissed()
      }
    },
    [
      clearDismissed,
      commandAvailable,
      discovery,
      dismissalContext,
      dismissed,
      draft,
      draftScopeKey,
      handleMentionChange,
      mentionNameMatches,
      pickerCommands,
      profile,
      sessionSkills
    ]
  )

  const readSkillOrigin = useCallback(
    (value: string): string | null =>
      resolveNativeChatSkillOrigin(draftScopeKey, value, skillOriginRef.current),
    [draftScopeKey]
  )
  const { classifySend, peekSendClassification } = useNativeChatSendClassification(
    agentCommands,
    readSkillOrigin,
    profile?.skillPrefix ?? null
  )
  const clearSkillOrigin = useCallback(() => {
    skillOriginRef.current = null
    onSkillOriginChange(null)
  }, [onSkillOriginChange])
  const isPickedSkill = useCallback(
    (value: string) => readSkillOrigin(value) !== null,
    [readSkillOrigin]
  )
  return {
    autocomplete,
    listboxId,
    retrySkills: discovery.retry,
    classifySend,
    peekSendClassification,
    clearSkillOrigin,
    isPickedSkill,
    capturePick,
    captureTypedUse,
    completeItem,
    completeMention,
    dismiss,
    handleDraftOrCaretChange,
    navigateSuggestion
  }
}
