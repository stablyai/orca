import { useContext, useMemo } from 'react'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatLiveTurnTakesSends } from '#shared/native-chat/transcript/turns/native-chat-messages-waiting-behind-live-turn'
import {
  noteStreamedTextRevisedList,
  rowsBesideStreamedText
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  NativeChatWaitingAgentMailContext,
  NativeChatWaitingAgentMailRowsContext
} from '../../queue/NativeChatWaitingAgentMailActions'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** Mail the running turn takes at once is drawn where its delivered row will stand, so the hand-off
 *  moves nothing. Mail that waits for the turn's end stays below the live line. */
export function useNativeChatJoiningAgentMail(
  turnRows: NativeChatTurnRows,
  input: {
    /** The live conversation is shown, and nothing in it (a prompt, a Stop) holds sends. */
    open: boolean
    journalItems: readonly AgentJournalRenderItem[] | undefined
    journalSubmissions: readonly AgentJournalSubmission[] | undefined
    latestTurn: AgentSessionLatestTurn | null | undefined
  }
): { turnRows: NativeChatTurnRows; mailJoins: boolean } {
  const mail = useContext(NativeChatWaitingAgentMailRowsContext)
  const queue = useContext(NativeChatWaitingAgentMailContext)
  const { open, journalSubmissions, latestTurn } = input
  const journalItems = input.journalItems && rowsBesideStreamedText(input.journalItems)
  const { liveTurnKey, messages, turnKeys, structureMessages } = turnRows
  const waiting =
    open && mail?.length && queue && !queue.steerInterrupts && !queue.steerHeld ? mail : null
  const joining = useMemo(
    () =>
      waiting &&
      liveTurnKey !== undefined &&
      journalItems &&
      nativeChatLiveTurnTakesSends(journalItems, journalSubmissions ?? [], latestTurn)
        ? waiting
        : null,
    [waiting, liveTurnKey, journalItems, journalSubmissions, latestTurn]
  )
  const saved = useMemo(
    () =>
      joining && {
        turnKeys: [...turnKeys, ...joining.map(() => liveTurnKey)],
        structureMessages: structureMessages && [...structureMessages, ...joining]
      },
    [joining, liveTurnKey, structureMessages, turnKeys]
  )
  return useMemo(() => {
    if (!joining || !saved) {
      return { turnRows, mailJoins: false }
    }
    const rows: readonly NativeChatMessage[] = [...messages, ...joining]
    return {
      turnRows: {
        ...turnRows,
        ...saved,
        messages: saved.structureMessages
          ? noteStreamedTextRevisedList(rows, saved.structureMessages)
          : rows
      },
      mailJoins: true
    }
  }, [joining, messages, saved, turnRows])
}
