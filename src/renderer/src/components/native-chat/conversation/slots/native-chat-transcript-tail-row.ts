import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentJournalSubmission } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { useMemo } from 'react'
import {
  nativeChatLiveTurnAnswered,
  nativeChatUnansweredPrompt
} from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'
import type { useNativeChatShownRows } from './use-native-chat-shown-rows'
import type { useNativeChatTurnStatus } from '../turns/use-native-chat-turn-status'

type TurnStatuses = ReturnType<typeof useNativeChatTurnStatus>

/** Holds the live turn's bar place for the line that stands there until the first output. */
const WAITING_BAR: TurnStatuses['active'] = {
  startedAt: null,
  thinking: false,
  workedSeconds: null
}

function waitingTargetAgent(
  id: string,
  deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined,
  journalSubmissions: readonly AgentJournalSubmission[] | undefined
): AgentType | undefined {
  const noticeTarget = deliveryNotices?.get(id)?.targetAgent
  if (noticeTarget) {
    return noticeTarget
  }
  if (!journalSubmissions) {
    return undefined
  }
  for (let i = journalSubmissions.length - 1; i >= 0; i -= 1) {
    const submission = journalSubmissions[i]!
    if (agentJournalSubmissionKey(submission.clientMessageId) === id) {
      return submission.targetSelection?.agent
    }
  }
  return undefined
}

/** The transcript's last line and the agent it names until the turn's first output; `delivering` until that agent takes the message. */
export function transcriptTailRow(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    rows: readonly NativeChatMessage[]
    /** useNativeChatLiveTurnAnswered */
    liveTurnAnswered: boolean
    liveTurnKey: string | undefined
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    journalSubmissions?: readonly AgentJournalSubmission[]
    inSubagent: boolean
    agent: AgentType
  }
): {
  tailRow: 'awaiting-input' | 'activity' | null
  waitingFor: string | null
  delivering: boolean
} {
  if (awaitingInput === 'unshown') {
    return { tailRow: 'awaiting-input', waitingFor: null, delivering: false }
  }
  // Refused, or a terminal echo no longer in flight (its write unconfirmed): never waited on.
  const failed = (row: NativeChatMessage) => {
    const notice = input.deliveryNotices?.get(row.id)
    return notice?.text !== undefined || (row.pendingSend === 'active' && notice?.sending !== true)
  }
  const prompt = input.inSubagent
    ? undefined
    : nativeChatUnansweredPrompt(input.rows, input.liveTurnAnswered, failed)
  // As t3code's isSendBusy: a send the host has not taken yet already works the chat.
  const sendBusy = prompt !== undefined && input.deliveryNotices?.get(prompt.id)?.sending === true
  if ((!isWorking && !sendBusy) || awaitingInput !== null) {
    return { tailRow: null, waitingFor: null, delivering: false }
  }
  const opener = input.liveTurnKey ?? prompt?.id
  const targetAgent =
    prompt === undefined
      ? undefined
      : ((opener !== undefined
          ? waitingTargetAgent(opener, input.deliveryNotices, input.journalSubmissions)
          : undefined) ??
        (prompt.id !== opener
          ? waitingTargetAgent(prompt.id, input.deliveryNotices, input.journalSubmissions)
          : undefined))
  return {
    tailRow: 'activity',
    waitingFor: prompt ? structuredAgentLabel(targetAgent ?? input.agent) : null,
    // The live turn's opener decides: a later send behind a taken turn waits on its agent.
    delivering: sendBusy && input.deliveryNotices?.get(opener ?? '')?.sending === true
  }
}

/** Read from the saved rows, whose turn keys hold while a reply streams, so a streamed frame reads no rows. */
export function useNativeChatLiveTurnAnswered(
  savedRows: readonly Pick<NativeChatMessage, 'role'>[],
  turnKeys: readonly (string | undefined)[],
  liveTurnKey: string | undefined
): boolean {
  return useMemo(
    () => nativeChatLiveTurnAnswered(savedRows, liveTurnKey, turnKeys),
    [savedRows, turnKeys, liveTurnKey]
  )
}

/** The tail line for the shown rows, and the turns' bars beside it: until the live turn's first output
 *  that turn has a bar with no clock, whose place the line takes. The live turn's output is found once
 *  per saved-rows change. */
export function useNativeChatTranscriptTail(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    shown: ReturnType<typeof useNativeChatShownRows>
    liveTurnKey: string | undefined
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    journalSubmissions?: readonly AgentJournalSubmission[]
    inSubagent: boolean
    agent: AgentType
    turnStatuses: TurnStatuses
  }
): ReturnType<typeof transcriptTailRow> & { thinking: boolean; turnBars: TurnStatuses } {
  const { messages: rows, structureMessages, turnKeys } = input.shown
  const liveTurnAnswered = useNativeChatLiveTurnAnswered(
    structureMessages ?? rows,
    turnKeys,
    input.liveTurnKey
  )
  const tail = transcriptTailRow(isWorking, awaitingInput, { ...input, rows, liveTurnAnswered })
  const { turnStatuses } = input
  const lineAlone = tail.waitingFor !== null && turnStatuses.active?.workedSeconds == null
  const turnBars = useMemo(
    () => (lineAlone ? { ...turnStatuses, active: WAITING_BAR } : turnStatuses),
    [lineAlone, turnStatuses]
  )
  return { ...tail, thinking: turnStatuses.active?.thinking === true, turnBars }
}
