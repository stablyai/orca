import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { useMemo } from 'react'
import {
  nativeChatLiveTurnAnswered,
  nativeChatUnansweredPrompt
} from '../../../../../../shared/native-chat/transcript/row-content/native-chat-live-line'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'
import type { useNativeChatShownRows } from './use-native-chat-shown-rows'

/** The transcript's last line, and the agent it names until the turn's first output. */
export function transcriptTailRow(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    rows: readonly NativeChatMessage[]
    /** useNativeChatLiveTurnAnswered */
    liveTurnAnswered: boolean
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    inSubagent: boolean
    agent: AgentType
  }
): { tailRow: 'awaiting-input' | 'activity' | null; waitingFor: string | null } {
  if (awaitingInput === 'unshown') {
    return { tailRow: 'awaiting-input', waitingFor: null }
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
    return { tailRow: null, waitingFor: null }
  }
  return { tailRow: 'activity', waitingFor: prompt ? structuredAgentLabel(input.agent) : null }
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

/** The tail line for the shown rows; the live turn's output is found once per saved-rows change. */
export function useNativeChatTranscriptTail(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    shown: ReturnType<typeof useNativeChatShownRows>
    liveTurnKey: string | undefined
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    inSubagent: boolean
    agent: AgentType
  }
): ReturnType<typeof transcriptTailRow> {
  const { messages: rows, structureMessages, turnKeys } = input.shown
  const liveTurnAnswered = useNativeChatLiveTurnAnswered(
    structureMessages ?? rows,
    turnKeys,
    input.liveTurnKey
  )
  return transcriptTailRow(isWorking, awaitingInput, { ...input, rows, liveTurnAnswered })
}
