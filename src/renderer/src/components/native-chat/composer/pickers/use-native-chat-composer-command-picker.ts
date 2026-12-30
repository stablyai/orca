import { useCallback, useMemo } from 'react'
import { prepareQueuedMessageEditText } from '../../../../../../shared/native-chat/input/queued-messages/queued-message-edit-command'
import { useNativeChatPickedAgentCommands } from './use-native-chat-picked-agent-commands'
import { useNativeChatComposerCatalog } from './use-native-chat-composer-catalog'
import {
  useNativeChatPickerState,
  type NativeChatPickerState
} from './use-native-chat-picker-state'
import {
  useNativeChatResumeCommand,
  type NativeChatResumeCommand
} from './use-native-chat-resume-command'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import { useNativeChatSideChatCommand } from './use-native-chat-side-chat-command'
import { useNativeChatMentionNameMatches } from '../../native-chat-composer-room'
import type { NativeChatComposerRoom } from '../native-chat-composer-types'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { isNativeChatSideChatCommand } from '../../../../../../shared/native-chat/input/commands/native-chat-side-chat-command'

type PickerArgs = Parameters<typeof useNativeChatPickerState>[0]
type ResumeArgs = Parameters<typeof useNativeChatResumeCommand>[0]

const isNotSideChatCommand = (item: NativeChatPickerItem): boolean =>
  !(item.kind === 'command' && item.orcaOwned && isNativeChatSideChatCommand(item.name))

export function useNativeChatComposerCommandPicker(
  args: Omit<
    PickerArgs,
    | 'agentCommands'
    | 'sessionSkills'
    | 'onPickerOpened'
    | 'onPickerDemand'
    | 'skillsChecking'
    | 'canUse'
    | 'persistSkillOrigin'
    | 'launchWorktreeId'
    | 'launchHostId'
    | 'launchRepoId'
    | 'mentionNameMatches'
    | keyof ResumeArgs['editor']
  > &
    Pick<ResumeArgs, 'editor' | 'setNotice'> & {
      structuredTransport: NativeChatStructuredComposerTransport | undefined
      /** An edit saves into a queued message; a launch prompt has no session to resume and
       *  lists its workspace's skills. */
      mode?: 'edit' | 'launch'
      room: NativeChatComposerRoom | undefined
    }
): {
  picker: NativeChatPickerState
  orcaCommands: NativeChatResumeCommand
  /** Send opens a `/btw` or `/side` draft as a side chat, so the editor shows it as one. */
  sideChat: boolean
  /** The draft is a side question whose fork is still opening. */
  sideChatOpening: (draft: string) => boolean
  /** The draft is the side question whose Send is opening that fork. */
  sideChatSent: (draft: string) => boolean
} {
  const { structuredTransport, editor, setNotice, mode, room, ...pickerArgs } = args
  const { agent, terminalTabId } = pickerArgs
  const pick =
    mode === undefined ? structuredTransport?.harnessSwitch?.pickedTargetSelection : undefined
  const pickedAgent = pick?.agent
  const pickedMenu = useNativeChatPickedAgentCommands(
    structuredTransport?.harnessSwitch?.target,
    structuredTransport?.sessionId,
    pick,
    /^\s*[/$]/.test(pickerArgs.draft)
  )
  const menuAgent = pickedAgent ?? agent
  const reported = pickedAgent ? pickedMenu.commands : structuredTransport?.sessionCommands
  const { agentCommands, sessionSkills } = useNativeChatComposerCatalog(
    agent,
    structuredTransport,
    menuAgent,
    reported
  )
  const hostSetsGoals = structuredTransport?.threadGoal !== undefined
  const hostSetsInteractionMode =
    structuredTransport?.optionSnapshot.some((entry) => entry.id === 'interactionMode') === true
  const opensMcpPanel = structuredTransport?.mcpPanel !== undefined
  const acceptsText = useMemo(
    () =>
      prepareQueuedMessageEditText(
        agent,
        reported,
        hostSetsGoals,
        hostSetsInteractionMode,
        opensMcpPanel
      ),
    [agent, reported, hostSetsGoals, hostSetsInteractionMode, opensMcpPanel]
  )
  const sideChatReady = structuredTransport?.sideChat?.notReadyReason === null
  const onPickerDemand = pickedAgent ? pickedMenu.setOpen : structuredTransport?.setCommandsMenuOpen
  const listed = useNativeChatPickerState({
    ...pickerArgs,
    agent: menuAgent,
    ...(mode === 'launch'
      ? {
          launchWorktreeId: structuredTransport?.worktreeId,
          launchHostId: structuredTransport?.skillHostId,
          launchRepoId: structuredTransport?.skillRepoId
        }
      : {}),
    ...editor,
    agentCommands,
    // Not wrapped in a closure here: its scope would keep every earlier chat's picker reachable.
    acceptsCommandText: mode === undefined ? undefined : acceptsText,
    canUse: sideChatReady ? undefined : isNotSideChatCommand,
    sessionSkills,
    mentionNameMatches: useNativeChatMentionNameMatches(room),
    onPickerDemand,
    onPickerOpened: onPickerDemand ? undefined : structuredTransport?.refreshCommands,
    persistSkillOrigin: mode !== 'edit',
    skillsChecking: pickedAgent
      ? pickedMenu.checking
      : structuredTransport?.commandsChecking === true
  })
  const { completeItem: complete } = listed
  const { textareaRef } = editor
  // Tab, Enter or a click: a picked `/btw` reads as the pill, as a typed `/btw ` does.
  const completeItem = useCallback(
    (item: NativeChatPickerItem) => {
      complete(item)
      if (item.kind === 'command' && item.orcaOwned && isNativeChatSideChatCommand(item.name)) {
        textareaRef.current?.pillSideChatCommand?.()
      }
    },
    [complete, textareaRef]
  )
  const picker = { ...listed, completeItem }
  const resume = useNativeChatResumeCommand({
    structuredTransport,
    agent,
    terminalTabId,
    picker,
    editor,
    setNotice
  })
  const side = useNativeChatSideChatCommand({ structuredTransport, picker, editor })
  // `/btw` and `/resume` never collide, so each draft and pick has at most one owner.
  const { consume: sideConsume, matchesDraft: sideMatches, interceptPick: sideIntercept } = side
  const {
    consume: resumeConsume,
    matchesDraft: resumeMatches,
    interceptPick: resumeIntercept
  } = resume
  const orcaCommands = useMemo(
    (): NativeChatResumeCommand => ({
      matchesDraft: (draft) => sideMatches(draft) || resumeMatches(draft),
      consume: (draft) => sideConsume(draft) || resumeConsume(draft),
      interceptPick: (pick) => sideIntercept(resumeIntercept(pick))
    }),
    [resumeConsume, resumeIntercept, resumeMatches, sideConsume, sideIntercept, sideMatches]
  )
  return {
    picker,
    orcaCommands,
    sideChat: mode === undefined && structuredTransport?.sideChat !== undefined,
    sideChatOpening: side.opening,
    sideChatSent: side.sent
  }
}
