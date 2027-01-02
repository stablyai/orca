import type { NativeChatAwaitingInput } from '#shared/native-chat/transcript/turns/native-chat-terminal-turn'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { useEffect, useMemo, useState } from 'react'
import { isShellActivityToolCall } from '#shared/native-chat/tools/native-chat-tool-icon'
import type { NativeChatLiveTail } from '#shared/native-chat/tools/native-chat-live-step'
import { agentJournalItemSubagentId } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { NativeChatLiveStep, NativeChatShownPauses } from '../turns/NativeChatLiveClock'
import {
  nativeChatLiveTurnAnswered,
  nativeChatUnansweredPrompt
} from '#shared/native-chat/transcript/row-content/native-chat-live-line'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import type { HostStructuredAgentsStatuses } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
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
    executionHostId?: string
    statuses?: HostStructuredAgentsStatuses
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
    waitingFor: prompt
      ? structuredAgentLabel(targetAgent ?? input.agent, input.executionHostId, input.statuses)
      : null,
    // The live turn's opener decides: a later send behind a taken turn waits on its agent.
    delivering: sendBusy && input.deliveryNotices?.get(opener ?? '')?.sending === true
  }
}

/** Read from the saved rows, whose turn keys hold while a reply streams, so a streamed frame reads no rows. */
function useNativeChatLiveTurnAnswered(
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
 *  that turn has a bar even before its clock starts, whose place the line can take. The live turn's
 *  output is found once per saved-rows change. */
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
    executionHostId?: string
    turnStatuses: TurnStatuses
  }
): ReturnType<typeof transcriptTailRow> & { turnBars: TurnStatuses } {
  const { revision, statuses } = useHostAgentCatalogRevision(input.executionHostId)
  const { messages: rows, structureMessages, turnKeys } = input.shown
  const liveTurnAnswered = useNativeChatLiveTurnAnswered(
    structureMessages ?? rows,
    turnKeys,
    input.liveTurnKey
  )
  const tail = recomputeOn([revision, statuses], () =>
    transcriptTailRow(isWorking, awaitingInput, { ...input, rows, liveTurnAnswered, statuses })
  )
  const { turnStatuses, liveTurnKey, inSubagent } = input
  const unanswered = tail.tailRow === 'activity' && !inSubagent && !liveTurnAnswered
  const opens = (row: NativeChatMessage, at: number): boolean =>
    row.role === 'user' && turnKeys[at] === liveTurnKey
  // A turn the agent began itself has no message to wait behind; a notice in it is no output.
  const selfBegun = unanswered && liveTurnKey !== undefined && !rows.some(opens)
  const waitingFor =
    tail.waitingFor ??
    (selfBegun
      ? recomputeOn([revision, statuses], () =>
          structuredAgentLabel(input.agent, input.executionHostId, statuses)
        )
      : null)
  const lacksBar = waitingFor !== null && turnStatuses.active === null
  const turnBars = useMemo(
    () => (lacksBar ? { ...turnStatuses, active: NO_CLOCK } : turnStatuses),
    [lacksBar, turnStatuses]
  )
  return { ...tail, waitingFor, turnBars }
}

const COMMAND_DELAY_MS = 200
/** A pause shorter than this between two calls is not drawn: the finished call still reads as running. */
const PAUSE_DELAY_MS = 1000

type SeenStep = {
  transcriptKey: string
  key: string
  startedAt: number
  /** Since when the turn has shown a pause after a tool, with no thought in it. */
  pauseStart?: number
  delayingCommand?: boolean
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
  if (step.delayingCommand) {
    return step.startedAt + COMMAND_DELAY_MS
  }
  return step.delayingPause ? step.startedAt + PAUSE_DELAY_MS : undefined
}

function revealStep(step: SeenStep): SeenStep {
  return step.delayingCommand
    ? { ...step, delayingCommand: false, pauseStart: undefined }
    : { ...step, delayingPause: undefined }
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
    if (seen.pauseStart !== undefined && tail.kind === 'quiet' && tail.thoughts.length > 0) {
      return { ...seen, pauseStart: undefined }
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
      tail.call && seen && !seen.delayingCommand && seen.key.startsWith(`${turnKey}:running:`)
        ? { callSeconds: Math.max(0, Math.floor((now - seen.startedAt) / 1000)) }
        : undefined
    return {
      ...step,
      delayingPause,
      quietSince: startedAt,
      ...(tail.thoughts.length > 0 ? {} : { pauseStart: startedAt })
    }
  }
  if (tail.kind === 'running') {
    // Only a pause on screen holds a command back: after a running call the next one takes its place.
    const delayingCommand =
      seen?.pauseStart !== undefined &&
      seen.key.startsWith(`${turnKey}:`) &&
      !seen.delayingPause &&
      isShellActivityToolCall(tail.call) &&
      now - startedAt < COMMAND_DELAY_MS
    return {
      ...step,
      delayingCommand,
      pauseStart: delayingCommand ? seen?.pauseStart : undefined
    }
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
  const { startedAt, delayingCommand, delayingPause } = step
  const { quietSince } = step
  const lastCall = tail.kind === 'quiet' ? tail.call : undefined
  const call =
    tail.kind === 'running' || (tail.kind === 'quiet' && delayingPause) ? tail.call : undefined
  // Keep the summary and Thinking line together until a command lasts long enough to show.
  const previousPauseStart = delayingCommand ? step.pauseStart : undefined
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
      delayingCommand,
      endedCallSeconds: delayingPause?.callSeconds,
      previousPauseStart,
      pause:
        quietSince !== undefined && lastCall
          ? { call: lastCall, startedAt: quietSince }
          : undefined,
      startedAt,
      shownPauses,
      inView
    }),
    [
      call,
      delayingCommand,
      delayingPause,
      previousPauseStart,
      quietSince,
      lastCall,
      startedAt,
      shownPauses,
      inView
    ]
  )
}
