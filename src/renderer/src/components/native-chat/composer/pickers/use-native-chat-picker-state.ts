import { useNativeChatPickerContext } from './use-native-chat-picker-context'
import type {
  applyNativeChatMention as applyMention,
  NativeChatComposerInput
} from '../editor/native-chat-composer-input'
import { skillTokenLead, useNativeChatPickerCompletion } from './use-native-chat-picker-completion'
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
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
import type {
  NativeChatPickerItem,
  NativeChatPickerSkill
} from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { nativeChatPickerCommands } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { setNativeChatComposerDraftSkillOrigin } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import {
  isLiveNativeChatSkillOrigin,
  resolveNativeChatSkillOrigin
} from './native-chat-picked-skill-origin'
import { useNativeChatSkills } from './use-native-chat-skills'
import {
  useNativeChatSkillInsertion,
  useNativeChatSkillListWait
} from './use-native-chat-skill-insertion'
import {
  useNativeChatPastedSkills,
  type NativeChatPastedSkills
} from './use-native-chat-pasted-skills'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'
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
  /** `NativeChatComposerHandle.insertSkill`. */
  insertSkill: NonNullable<NativeChatComposerHandle['insertSkill']>
  /** Turns the skills a paste names into their pills. */
  pastedSkills: NativeChatPastedSkills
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
  /** The machine of a launch panel with no workspace yet. */
  launchHost?: RuntimeClientTarget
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
    launchHost,
    draftScopeKey,
    draft,
    caret,
    agentCommands,
    recalledFromHistory,
    disabled,
    isComposing,
    sessionSkills,
    commandAvailable,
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
  const [skillAsks, setSkillAsks] = useState(0)
  const skillPickerTriggered =
    !disabled && (skillAsks > 0 || isSkillPickerTriggered(draft.slice(0, caret), profile))
  const discovery = useNativeChatSkills(
    agent,
    terminalTabId,
    skillPickerTriggered,
    launchWorktreeId,
    launchHost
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
            mentionNameMatches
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

  const menuOpen = autocomplete.mode === 'slash' || skillAsks > 0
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

  const { completeItem, completeMention, insertSkillToken } = useNativeChatPickerCompletion({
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

  const placeSkill = useCallback(
    (name: string, lastTry: boolean): 'skill' | 'text' | null => {
      const input = textareaRef.current
      if (!input || input.disabled || isComposing()) {
        return null
      }
      const at = input.selectionStart ?? input.value.length
      const prefix = profile?.skillNamePrefix ?? ''
      const invoked = name.startsWith(prefix) ? name : `${prefix}${name}`
      const token = `${profile?.skillPrefix ?? '/'}${invoked}`
      const typed = `${input.value.slice(0, at)}${skillTokenLead(input.value, at)}${token}`
      // What the menu would list had the user typed the name there, so both agree on what exists.
      const menu = deriveComposerAutocomplete(
        typed,
        typed.length,
        pickerCommands,
        discovery.skills,
        profile,
        discovery,
        null,
        sessionSkills,
        commandAvailable
      )
      if (menu.mode !== 'slash') {
        return null
      }
      const named = menu.items.filter(
        (item): item is NativeChatPickerSkill =>
          item.kind === 'skill' && item.name === invoked && !item.unavailableReason
      )
      if (named.length === 1) {
        insertSkillToken(named[0].token, named[0])
        return 'skill'
      }
      if (named.length === 0) {
        // Claude reports a skill as a plain command until its first turn; a disk scan may not find it.
        const unsorted = pickerCommands.some((row) => row.kindUnspecified && row.name === invoked)
        const scanned = discovery.status === 'ready' || discovery.status === 'error'
        // An empty list is `ready` while the agent is still being asked for its skills.
        const listed = menu.skillStatus === 'ready' && !skillsChecking
        if (unsorted ? !lastTry && !scanned : !lastTry || listed) {
          return null
        }
      }
      insertSkillToken(token)
      return 'text'
    },
    [
      commandAvailable,
      discovery,
      insertSkillToken,
      isComposing,
      pickerCommands,
      profile,
      sessionSkills,
      skillsChecking,
      textareaRef
    ]
  )

  const waitForList = useNativeChatSkillListWait(placeSkill, setSkillAsks)
  const insertSkill = useNativeChatSkillInsertion(placeSkill, waitForList)
  const pastedSkills = useNativeChatPastedSkills({
    agent,
    profile,
    agentCommands,
    sessionSkills,
    commandAvailable,
    discovery,
    skillsChecking,
    isComposing,
    textareaRef,
    setSkillOrigin: (origin) => {
      skillOriginRef.current = origin
      onSkillOriginChange(origin)
    },
    waitForList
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
    completeItem,
    insertSkill,
    pastedSkills,
    completeMention,
    dismiss,
    handleDraftOrCaretChange
  }
}
