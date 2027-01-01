import type { NativeChatAwaitingInput } from '#shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { useEffect, useMemo, useState } from 'react'
import type { NativeChatLiveTail } from '#shared/native-chat/tools/native-chat-live-step'
import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { NativeChatLiveStep, NativeChatShownPauses } from '../turns/NativeChatLiveClock'
import {
  nativeChatLiveTurnOutput,
  nativeChatUnansweredPrompt
} from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { isNativeChatRowInLiveWorkingTurn } from '#shared/native-chat/transcript/turns/native-chat-live-turn-membership'
import {
  nativeChatHeldReply,
  nativeChatHeldReplyCandidate,
  nativeChatReplyMayGrow
} from '#shared/native-chat/transcript/turns/native-chat-quiet-turns'
import { nativeChatReplyUndrawn } from '../../markdown/native-chat-first-drawn'
import { useNativeChatBotAnswers } from '../../messages/rows/native-chat-bot-answer-context'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import type { NativeChatDeliveryNotice } from '../../messages/rows/NativeChatMessageRow'
import {
  KEPT_TRANSCRIPTS_PER_TAB,
  useNativeChatViewMemory
} from '../../pane/ownership/native-chat-view-memory'
import type { useNativeChatShownRows } from './use-native-chat-shown-rows'
import type { useNativeChatTurnStatus } from '../turns/use-native-chat-turn-status'

type TurnStatuses = ReturnType<typeof useNativeChatTurnStatus>

/** Holds the live turn's bar place while its clock has not started. */
const NO_CLOCK: TurnStatuses['active'] = { startedAt: null, thinking: false, workedSeconds: null }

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
function transcriptTailRow(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    heldReply: number
    rows: readonly NativeChatMessage[]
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
  // Refused, or a terminal echo no longer in flight (its write unconfirmed): never waited on. Nor is a
  // reply still held back an answer.
  const held = input.rows[input.heldReply]
  const failed = (row: NativeChatMessage) => {
    const notice = input.deliveryNotices?.get(row.id)
    return (
      row === held ||
      notice?.text !== undefined ||
      (row.pendingSend === 'active' && notice?.sending !== true)
    )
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

/** The tail line for the shown rows, and the turns' bars beside it: until the live turn's first output
 *  that turn has a bar even before its clock starts, whose place the line can take. The live turn's
 *  output is found once per saved-rows change. */
export function useNativeChatTranscriptTail(
  isWorking: boolean,
  awaitingInput: NativeChatAwaitingInput | null,
  input: {
    shown: ReturnType<typeof useNativeChatShownRows>
    unresolvedRowIds: ReadonlySet<string> | undefined
    liveTurnKey: string | undefined
    deliveryNotices: ReadonlyMap<string, NativeChatDeliveryNotice> | undefined
    journalSubmissions?: readonly AgentJournalSubmission[]
    inSubagent: boolean
    agent: AgentType
    turnStatuses: TurnStatuses
  }
): ReturnType<typeof transcriptTailRow> & { turnBars: TurnStatuses; heldReply: number } {
  const { messages: rows, structureMessages, turnKeys } = input.shown
  const botAnswers = useNativeChatBotAnswers()
  const savedRows = structureMessages?.length === rows.length ? structureMessages : rows
  const candidate = useMemo(() => nativeChatHeldReplyCandidate(savedRows), [savedRows])
  // From the streamed rows: saved ones learn only later that its text draws.
  const heldReply = nativeChatHeldReply(
    rows,
    {
      working: (index) =>
        isNativeChatRowInLiveWorkingTurn(
          turnKeys[index],
          input.liveTurnKey,
          isWorking,
          input.unresolvedRowIds?.has(rows[index]!.id)
        ),
      botAnswers,
      holdUndrawn: nativeChatReplyUndrawn
    },
    candidate
  )
  // Read from the saved rows, whose turn keys hold while a reply streams, so a streamed frame reads no rows.
  const output = useMemo(
    () => nativeChatLiveTurnOutput(savedRows, input.liveTurnKey, turnKeys),
    [savedRows, turnKeys, input.liveTurnKey]
  )
  const holdsOnlyOutput = output.first === heldReply && output.last === heldReply
  // A finished reply answers its turn even when it draws nothing.
  const growingReply = heldReply !== -1 && nativeChatReplyMayGrow(rows[heldReply]!) ? heldReply : -1
  const liveTurnAnswered = output.first !== -1 && !(holdsOnlyOutput && growingReply !== -1)
  const tail = transcriptTailRow(isWorking, awaitingInput, {
    ...input,
    rows,
    liveTurnAnswered,
    heldReply: growingReply
  })
  const { turnStatuses, liveTurnKey, inSubagent } = input
  const unanswered = tail.tailRow === 'activity' && !inSubagent && !liveTurnAnswered
  const opens = (row: NativeChatMessage, at: number): boolean =>
    row.role === 'user' && turnKeys[at] === liveTurnKey
  // A turn the agent began itself has no message to wait behind; a notice in it is no output.
  const selfBegun = unanswered && liveTurnKey !== undefined && rows.findLast(opens) === undefined
  const waitingFor = tail.waitingFor ?? (selfBegun ? structuredAgentLabel(input.agent) : null)
  const lacksBar = waitingFor !== null && turnStatuses.active === null
  const turnBars = useMemo(
    () => (lacksBar ? { ...turnStatuses, active: NO_CLOCK } : turnStatuses),
    [lacksBar, turnStatuses]
  )
  // Under earlier output, a finished silent reply still leaves that output's line standing.
  return {
    ...tail,
    waitingFor,
    turnBars,
    heldReply: holdsOnlyOutput ? growingReply : heldReply
  }
}

/** A pause shorter than this between two calls is not drawn: the finished call still reads as running. */
const PAUSE_DELAY_MS = 1000

type SeenStep = {
  transcriptKey: string
  key: string
  startedAt: number
  /** Set while a pause is too short to draw: how long the call before it ran. */
  delayingPause?: { callSeconds: number }
  /** Since when no call has run, after a tool. */
  quietSince?: number
}

type LiveStepSource = {
  transcriptKey: string
  liveTurnKey: string | undefined
  journalItems?: readonly AgentJournalRenderItem[]
  hostClockOffsetMs?: number
  /** A retry, compaction or other named activity takes the quiet line, whose clock starts after it. */
  heldUp: boolean
  /** The pause's newest thought, while it is still open. */
  openThoughtId?: string
  /** False while the chat is hidden or behind its host. */
  readCurrent?: boolean
}

function stepRevealsAt(step: SeenStep): number | undefined {
  return step.delayingPause ? step.startedAt + PAUSE_DELAY_MS : undefined
}

function revealStep(step: SeenStep): SeenStep {
  return { ...step, delayingPause: undefined }
}

/** The host's time for the step on the turn's latched clock, else when this chat first saw it. Outside
 *  the hook, where the React Compiler would keep the first clock it read. */
function seeStep(
  seen: SeenStep | null,
  tail: NativeChatLiveTail,
  { transcriptKey, liveTurnKey, journalItems, hostClockOffsetMs, heldUp }: LiveStepSource
): SeenStep {
  const turnKey = `${transcriptKey}:${liveTurnKey ?? ''}`
  const holdKey = `${turnKey}:held`
  const id = tail.kind === 'reply' ? '' : (tail.id ?? '')
  const key = tail.kind === 'quiet' && heldUp ? holdKey : `${turnKey}:${tail.kind}:${id}`
  if (seen?.key === key) {
    // A hidden chat can outlive the timer that would have revealed this step.
    const revealsAt = stepRevealsAt(seen)
    if (revealsAt !== undefined && Date.now() >= revealsAt) {
      return revealStep(seen)
    }
    return seen
  }
  let hostStart = tail.kind === 'quiet' && seen?.key !== holdKey ? tail.startedAt : undefined
  if (tail.kind === 'running') {
    hostStart = journalItems?.findLast(
      (item) =>
        item.body.kind === 'tool-call' &&
        (item.body.callId ?? item.itemId) === tail.call.callId &&
        // Agents number their calls on their own, so two can use one id.
        agentJournalItemSubagentId(item) === tail.agentId
    )?.observedAt
  }
  const now = Date.now()
  const startedAt =
    hostStart === undefined || hostClockOffsetMs === undefined
      ? now
      : Math.min(now, hostStart + hostClockOffsetMs)
  const step = { transcriptKey, key, startedAt }
  if (tail.kind === 'quiet' && tail.afterTool && !heldUp) {
    const delayingPause =
      tail.call && seen && seen.key.startsWith(`${turnKey}:running:`)
        ? { callSeconds: Math.max(0, Math.floor((now - seen.startedAt) / 1000)) }
        : undefined
    return { ...step, delayingPause, quietSince: startedAt }
  }
  return step
}

/** The live step and when it began. */
export function useNativeChatLiveStep(
  tail: NativeChatLiveTail,
  source: LiveStepSource
): NativeChatLiveStep {
  // Kept with the chat tab: leaving the chat releases this view, which must not restart the step's clock.
  const { saved, write } = useNativeChatViewMemory<SeenStep>(
    `live-step:${source.transcriptKey}`,
    KEPT_TRANSCRIPTS_PER_TAB
  )
  const [seen, setSeen] = useState<SeenStep | null>(null)
  const known = seen?.transcriptKey === source.transcriptKey ? seen : (saved ?? null)
  // Derive during render so a step's first paint already has its start.
  const step = seeStep(known, tail, source)
  if (step !== seen) {
    setSeen(step)
  }
  // A hold may be long over when the chat returns, so it must not count as what came just before.
  const held = tail.kind === 'quiet' && source.heldUp
  useEffect(() => write(held ? undefined : step), [write, held, step])
  const { startedAt, delayingPause, quietSince } = step
  const lastCall = tail.kind === 'quiet' ? tail.call : undefined
  const call =
    tail.kind === 'running' || (tail.kind === 'quiet' && delayingPause) ? tail.call : undefined
  useEffect(() => {
    const revealsAt = stepRevealsAt(step)
    if (revealsAt === undefined) {
      return
    }
    const timer = window.setTimeout(
      () => setSeen((current) => (current === step ? revealStep(step) : current)),
      Math.max(0, revealsAt - Date.now())
    )
    return () => window.clearTimeout(timer)
  }, [step])
  // What another visit showed says nothing about this one.
  const newVisit = () => ({ key: source.transcriptKey, shownPauses: new Map() })
  const [visit, setVisit] = useState<{ key: string; shownPauses: NativeChatShownPauses }>(newVisit)
  if (visit.key !== source.transcriptKey) {
    setVisit(newVisit())
  }
  const { shownPauses } = visit
  const heldThoughtId = source.heldUp ? source.openThoughtId : undefined
  useEffect(() => {
    const pause = heldThoughtId === undefined ? undefined : shownPauses.get(heldThoughtId)
    if (pause) {
      shownPauses.set(heldThoughtId!, { ...pause, heldUp: true })
    }
  }, [heldThoughtId, shownPauses])
  const inView = source.readCurrent !== false
  return useMemo(
    () => ({
      call,
      endedCallSeconds: delayingPause?.callSeconds,
      pause:
        quietSince !== undefined && lastCall
          ? { call: lastCall, startedAt: quietSince }
          : undefined,
      startedAt,
      shownPauses,
      inView
    }),
    [call, delayingPause, quietSince, lastCall, startedAt, shownPauses, inView]
  )
}
