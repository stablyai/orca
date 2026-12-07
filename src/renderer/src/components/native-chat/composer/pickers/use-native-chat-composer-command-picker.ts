import { useCallback, useMemo } from 'react'
import { prepareQueuedMessageEditText } from '../../../../../../shared/native-chat/input/queued-messages/queued-message-edit-command'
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
import { isNativeChatBtwCommand } from '../../../../../../shared/native-chat/input/commands/native-chat-btw-command'
import { useNativeChatBtw, type NativeChatBtwState } from '../btw/use-native-chat-btw'

type PickerArgs = Parameters<typeof useNativeChatPickerState>[0]
type ResumeArgs = Parameters<typeof useNativeChatResumeCommand>[0]

export function useNativeChatComposerCommandPicker(
  args: Omit<
    PickerArgs,
    | 'agentCommands'
    | 'sessionSkills'
    | 'onPickerOpened'
    | 'onPickerDemand'
    | 'skillsChecking'
    | 'launchWorktreeId'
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
  btwState: NativeChatBtwState | null
  dismissBtw: () => void
  btwInterrupt: (
    fallback: (() => void) | undefined,
    autocompleteOpen: boolean
  ) => (() => void) | undefined
} {
  const { structuredTransport, editor, setNotice, mode, room, ...pickerArgs } = args
  const { agent, terminalTabId } = pickerArgs
  const { agentCommands, sessionSkills } = useNativeChatComposerCatalog(agent, structuredTransport)
  const reported = structuredTransport?.sessionCommands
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
  const commandAvailable = useCallback(
    (name: string) => mode === undefined || acceptsText(`/${name}`),
    [mode, acceptsText]
  )
  const listed = useNativeChatPickerState({
    ...pickerArgs,
    ...(mode === 'launch' ? { launchWorktreeId: structuredTransport?.worktreeId } : {}),
    ...editor,
    agentCommands,
    commandAvailable,
    sessionSkills,
    mentionNameMatches: useNativeChatMentionNameMatches(room),
    onPickerDemand: structuredTransport?.setCommandsMenuOpen,
    skillsChecking: structuredTransport?.commandsChecking === true,
    ...(!structuredTransport?.setCommandsMenuOpen && structuredTransport?.refreshCommands
      ? { onPickerOpened: structuredTransport.refreshCommands }
      : {})
  })
  const { completeItem: complete } = listed
  const { textareaRef } = editor
  // Tab, Enter or a click: a picked `/btw` reads as the pill, as a typed `/btw ` does.
  const completeItem = useCallback(
    (item: NativeChatPickerItem) => {
      complete(item)
      if (
        item.kind === 'command' &&
        item.orcaOwned &&
        (isNativeChatSideChatCommand(item.name) || isNativeChatBtwCommand(item.name))
      ) {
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
  const btw = useNativeChatBtw({
    structuredTransport,
    draftScopeKey: pickerArgs.draftScopeKey,
    picker,
    editor,
    setNotice
  })
  // `/side`, `/btw`, and `/resume` never collide, so each draft and pick has at most one owner.
  const { consume: sideConsume, matchesDraft: sideMatches, interceptPick: sideIntercept } = side
  const { consume: btwConsume, matchesDraft: btwMatches, interceptPick: btwIntercept } = btw
  const {
    consume: resumeConsume,
    matchesDraft: resumeMatches,
    interceptPick: resumeIntercept
  } = resume
  const orcaCommands = useMemo(
    (): NativeChatResumeCommand => ({
      matchesDraft: (draft) => sideMatches(draft) || btwMatches(draft) || resumeMatches(draft),
      consume: (draft) => sideConsume(draft) || btwConsume(draft) || resumeConsume(draft),
      interceptPick: (pick) => btwIntercept(sideIntercept(resumeIntercept(pick)))
    }),
    [
      btwConsume,
      btwIntercept,
      btwMatches,
      resumeConsume,
      resumeIntercept,
      resumeMatches,
      sideConsume,
      sideIntercept,
      sideMatches
    ]
  )
  return {
    picker,
    orcaCommands,
    sideChat:
      mode === undefined &&
      (structuredTransport?.sideChat !== undefined || structuredTransport?.askBtw !== undefined),
    sideChatOpening: side.opening,
    sideChatSent: side.sent,
    btwState: btw.state,
    dismissBtw: btw.dismiss,
    btwInterrupt: (fallback, autocompleteOpen) =>
      btw.state && mode === undefined
        ? () => {
            if (!autocompleteOpen) {
              btw.dismiss()
            }
          }
        : fallback
  }
}
