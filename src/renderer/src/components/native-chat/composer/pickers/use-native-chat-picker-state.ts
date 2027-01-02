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
import type { AgentSessionSlashCommand } from '#shared/agent-session/agent-session-wire'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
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
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { nativeChatPickerCommands } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { setNativeChatComposerDraftSkillOrigin } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  isLiveNativeChatSkillOrigin,
  resolveNativeChatSkillOrigin
} from './native-chat-picked-skill-origin'
import { useNativeChatSkills } from './use-native-chat-skills'
import { useNativeChatSendClassification } from './use-native-chat-send-classification'
import { useNativeChatPickerDismissal } from './use-native-chat-picker-dismissal'

export type NativeChatPickerState = {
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
}

export function useNativeChatPickerState(args: {
  agent: AgentType
  terminalTabId: string
  /** A launch panel's workspace, whose skills it lists before any tab exists. */
  launchWorktreeId?: string
  launchHostId?: ExecutionHostId
  launchRepoId?: string
  draftScopeKey: string
  draft: string
  caret: number
  agentCommands: readonly SlashCommandSuggestion[]
  /** A message recalled from history is resent or walked past, not completed, until it is edited. */
  recalledFromHistory: boolean
  disabled: boolean
  isComposing: () => boolean
  /** Skill names the running session reports; undefined keeps the host disk scan. */
  acceptsCommandText?: (text: string) => boolean
  sessionSkills?: readonly NativeChatSessionSkill[]
  /** Reports that can confirm scanned rows without restricting the list. */
  scanReports?: readonly AgentSessionSlashCommand[]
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
    launchHostId,
    launchRepoId,
    draftScopeKey,
    draft,
    caret,
    agentCommands,
    recalledFromHistory,
    disabled,
    isComposing,
    sessionSkills,
    scanReports,
    acceptsCommandText,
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
  const skillPickerTriggered = !disabled && isSkillPickerTriggered(draft.slice(0, caret), profile)
  const discovery = useNativeChatSkills(
    agent,
    terminalTabId,
    skillPickerTriggered,
    launchWorktreeId,
    launchHostId,
    launchRepoId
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
            acceptsCommandText,
            mentionNameMatches
          ),
    [
      caret,
      acceptsCommandText,
      disabled,
      discovery,
      dismissalContext,
      dismissed,
      draft,
      mentionNameMatches,
      pickerCommands,
      profile,
      recalledFromHistory,
      sessionSkills
    ]
  )
  const autocomplete = useMemo<ComposerAutocomplete>(() => {
    if (derivedAutocomplete.mode !== 'slash') {
      return derivedAutocomplete
    }
    if (!scanReports) {
      return skillsChecking ? { ...derivedAutocomplete, skillsChecking } : derivedAutocomplete
    }
    const confirmed = new Set(
      pickerCommands.filter((command) => command.kindUnspecified).map((command) => command.name)
    )
    const confirmedFiles = new Set<string>()
    for (const entry of scanReports) {
      if (entry.kind === 'skill') {
        if (entry.path) {
          confirmedFiles.add(`${entry.name}\0${entry.path}`)
        } else {
          confirmed.add(entry.name)
        }
      }
    }
    const items = derivedAutocomplete.items.map((item) =>
      item.kind === 'skill' &&
      !item.unavailableReason &&
      !confirmed.has(item.name) &&
      !item.sources.some((source) => confirmedFiles.has(`${item.name}\0${source.skillFilePath}`))
        ? { ...item, unverified: true as const }
        : item
    )
    return { ...derivedAutocomplete, items, skillsChecking }
  }, [derivedAutocomplete, pickerCommands, scanReports, skillsChecking])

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

  const { completeItem, completeMention } = useNativeChatPickerCompletion({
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
  })

  const handleDraftOrCaretChange = useCallback(
    (value: string, nextCaret: number) => {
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
        acceptsCommandText,
        mentionNameMatches
      )
      if (next.mode === 'none' || next.triggerKey !== dismissed.triggerKey) {
        clearDismissed()
      }
    },
    [
      clearDismissed,
      acceptsCommandText,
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
    completeItem,
    completeMention,
    dismiss,
    handleDraftOrCaretChange
  }
}
