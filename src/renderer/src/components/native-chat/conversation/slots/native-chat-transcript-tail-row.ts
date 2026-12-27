import type { NativeChatAwaitingInput } from '../../../../../../shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { useMemo, useState } from 'react'
import {
  nativeChatLiveTail,
  type NativeChatLiveTail
} from '../../../../../../shared/native-chat/tools/native-chat-live-step'
import { isNativeChatRowInLiveWorkingTurn } from '../../../../../../shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import { deriveNativeChatRowContent } from '../../../../../../shared/native-chat/transcript/row-content/native-chat-row-content'
import type { NativeChatLiveSession } from '../../session/terminal/read/native-chat-live-session-contract'
import type { NativeChatLiveStep } from '../turns/NativeChatLiveClock'
import {
  nativeChatLiveTurnAnswered,
  nativeChatUnansweredPrompt,
  type NativeChatLiveLine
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
  const { turnStatuses, liveTurnKey, inSubagent } = input
  const unanswered = tail.tailRow === 'activity' && !inSubagent && !liveTurnAnswered
  const opens = (row: NativeChatMessage, at: number): boolean =>
    row.role === 'user' && turnKeys[at] === liveTurnKey
  // A turn the agent began itself has no message to wait behind; a notice in it is no output.
  const selfBegun = unanswered && liveTurnKey !== undefined && !rows.some(opens)
  const waitingFor = tail.waitingFor ?? (selfBegun ? structuredAgentLabel(input.agent) : null)
  const lineAlone = waitingFor !== null && turnStatuses.active?.workedSeconds == null
  const turnBars = useMemo(
    () => (lineAlone ? { ...turnStatuses, active: WAITING_BAR } : turnStatuses),
    [lineAlone, turnStatuses]
  )
  return { ...tail, waitingFor, thinking: turnStatuses.active?.thinking === true, turnBars }
}

export const NO_LIVE_TURN_ROWS: readonly NativeChatMessage[] = []
const NOT_WORKING: NativeChatLiveTail = { kind: 'quiet' }

/** The rows while any is in the live turn, and what that turn is doing at its end. Both read the saved
 *  rows, which hold while a reply's words grow, so a streamed frame reads none. */
export function useNativeChatLiveTurnRows(
  structureRows: readonly NativeChatMessage[],
  turnKeys: readonly (string | undefined)[],
  liveTurnKey: string | undefined,
  working: boolean,
  unresolvedRowIds: ReadonlySet<string> | undefined
): { liveTurnRows: readonly NativeChatMessage[]; liveTail: NativeChatLiveTail } {
  return useMemo(() => {
    const inLiveTurn = (index: number): boolean =>
      isNativeChatRowInLiveWorkingTurn(
        turnKeys[index],
        liveTurnKey,
        working,
        unresolvedRowIds?.has(structureRows[index]!.id)
      )
    return {
      liveTurnRows:
        working && structureRows.some((_, index) => inLiveTurn(index))
          ? structureRows
          : NO_LIVE_TURN_ROWS,
      liveTail: working ? nativeChatLiveTail(structureRows, inLiveTurn) : NOT_WORKING
    }
  }, [structureRows, turnKeys, liveTurnKey, working, unresolvedRowIds])
}

/** One line stands for a thought until the next step, so "Thought for" never sits above "Thinking for". */
export function withEndedThought(
  line: NativeChatLiveLine | null,
  tail: NativeChatLiveTail
): NativeChatLiveLine | null {
  const thought = tail.kind === 'quiet' ? tail.endedThought : undefined
  if (!line || !thought || line.stopping || line.retry || line.activityText) {
    return line
  }
  const { markdown } = deriveNativeChatRowContent(thought.blocks)
  return { ...line, reasoning: markdown.trim() ? { message: thought, markdown } : null }
}

type SeenStep = { key: string; startedAt: number | null; current: boolean }

type LiveStepSource = {
  transcriptKey: string
  liveTurnKey: string | undefined
  session: Pick<NativeChatLiveSession, 'agent' | 'readCurrent' | 'readPhase'>
  journalItems?: readonly AgentJournalRenderItem[]
  hostClockOffsetMs?: number
  /** A retry, compaction or other named activity takes the quiet line, whose clock starts after it. */
  heldUp: boolean
}

/** The host's time for the step on the turn's latched clock, else when this chat saw it begin. A step
 *  that began while the chat was behind its host, before or after, has no known start. */
function seeStep(
  seen: SeenStep | null,
  tail: NativeChatLiveTail,
  source: LiveStepSource,
  readClock: () => number
): SeenStep {
  const { transcriptKey, session, journalItems, hostClockOffsetMs, heldUp } = source
  const turnKey = `${transcriptKey}:${source.liveTurnKey ?? ''}`
  const current = session.readCurrent ?? session.readPhase === 'ready'
  const holdKey = `${turnKey}:held`
  const key =
    tail.kind === 'quiet' && heldUp
      ? holdKey
      : `${turnKey}:${tail.kind}:${tail.kind === 'reply' ? '' : (tail.id ?? '')}`
  if (seen?.key === key) {
    return seen.current === current ? seen : { ...seen, current }
  }
  const now = readClock()
  let hostStart: number | undefined
  if (tail.kind === 'running') {
    hostStart = journalItems?.findLast(
      ({ itemId, body }) =>
        body.kind === 'tool-call' && (body.callId ?? itemId) === tail.call.callId
    )?.observedAt
  } else if (tail.kind === 'quiet' && seen?.key !== holdKey) {
    hostStart = tail.startedAt
  }
  if (hostStart !== undefined && hostClockOffsetMs !== undefined) {
    return { key, startedAt: Math.min(now, hostStart + hostClockOffsetMs), current }
  }
  const witnessed = current && seen?.current === true && seen.key.startsWith(`${transcriptKey}:`)
  // As the turn's own clock does, a call from a host that sends no clock counts from first sight.
  const counts = witnessed || (tail.kind === 'running' && hostStart !== undefined)
  return { key, startedAt: counts ? now : null, current }
}

/** The live step and when it began. */
export function useNativeChatLiveStep(
  tail: NativeChatLiveTail,
  source: LiveStepSource
): NativeChatLiveStep {
  const [seen, setSeen] = useState<SeenStep | null>(null)
  // Derive during render so a step's first paint already has its start.
  const step = seeStep(seen, tail, source, Date.now)
  if (step !== seen) {
    setSeen(step)
  }
  const call = tail.kind === 'running' ? tail.call : undefined
  const { startedAt } = step
  return useMemo(() => ({ call, startedAt }), [call, startedAt])
}
