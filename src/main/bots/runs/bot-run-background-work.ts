import { isRootAgentJournalItem } from '#shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import type {
  AgentJournalRenderItem,
  AgentJournalSnapshot,
  AgentJournalTurnLifecycle
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
import {
  structuredAgentSessionTurnFailureDetail,
  structuredAgentSessionTurnFailureLine
} from '#shared/agent-session/requests/structured-agent-session-turn-failure'
import { rootAssistantProseWithPages } from '#shared/agent-session/requests/structured-agent-session-assistant-prose'
import { structuredAgentSessionTurnReply } from '#shared/agent-session/requests/structured-agent-session-turn-reply'
import {
  nativeChatVisualDirectiveLines,
  withoutNativeChatVisualDirectiveLines
} from '#shared/native-chat/visuals/native-chat-visual-directive'
import {
  hasBackgroundWorkSince,
  type LiveBackgroundWorkListener,
  type LiveBackgroundWorkSummary
} from '#shared/agent-status/child-work/agent-background-work'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { AutomationClaudeChatTurn } from '#shared/backend/backend-service-constants'
import { awakeNow } from '../../power/awake-clock'
import { awakeClock, type BackgroundRunPower } from '../automations/bot-background-run'

export type BackgroundWaitScope = {
  waitingSince: AgentJournalCursor | undefined
  /** Calls made in a wake turn after a message joined it; work they launched never holds the run. */
  joinedLaunches?: ReadonlySet<string>
}

/** Awake-time wait cap and blocking -> clear subscription for a bot run's background work. */
export function createBackgroundWait(
  subscribe: ((fn: LiveBackgroundWorkListener, id?: string) => () => void) | undefined,
  sessionId: string,
  opts: {
    enabled: boolean
    limitMs: number
    power?: Pick<BackgroundRunPower, 'awakeNow'>
    onClear: (waiting: boolean) => void
    onExpire: () => void
  }
) {
  let waiting: BackgroundWaitScope | undefined
  let cap: { expired: () => boolean; stop: () => void } | undefined
  const off =
    opts.enabled && subscribe
      ? subscribe((_, work) => {
          if (
            !waiting ||
            !hasBackgroundWorkSince(work, waiting.waitingSince, waiting.joinedLaunches)
          ) {
            opts.onClear(waiting !== undefined)
          }
        }, sessionId)
      : () => {}
  return {
    expired: () => cap?.expired() ?? false,
    /** Holds for work first seen since the run's turn opened; an unknown opening holds for all. */
    arm: (scope: BackgroundWaitScope) => {
      waiting = scope
      if (cap) {
        return
      }
      const clock = awakeClock(opts.power ?? { awakeNow })
      const done = Promise.withResolvers<void>()
      cap = { expired: () => clock.awakeFor() >= opts.limitMs, stop: () => done.resolve() }
      void clock.limit(done.promise, opts.limitMs).then((r) => r === 'timed_out' && opts.onExpire())
    },
    /** A continuation's own work gets a full wait, not what the cut turn left of it. */
    restart: () => (cap?.stop(), (cap = waiting = undefined)),
    stop: () => (cap?.stop(), off())
  }
}

/** What a turn's end says; with `rootAssistantProseWithPages`, its pages' directives too. */
export function runTurnMessage(
  items: readonly AgentJournalRenderItem[],
  turnItemId: string,
  outcome: AgentJournalTurnOutcome,
  proseOf?: typeof rootAssistantProseWithPages
): string {
  const reply = structuredAgentSessionTurnReply(items, turnItemId, proseOf)
  return (outcome === 'success' ? reply.botProse : undefined) || reply.prose || ''
}

/** Set only where the answer holds a page its words leave out; every word of `message` stays. */
export function pagesBeside(message: string, drawn: string): { messageWithPages?: string } {
  if (!drawn.trim() || drawn === message) {
    return {}
  }
  const words = message.trim()
  if (withoutNativeChatVisualDirectiveLines(drawn).includes(words)) {
    return { messageWithPages: drawn }
  }
  // A page can outrank words said before it, so the page's own reading may have left some out.
  const pages = nativeChatVisualDirectiveLines(drawn)
  return pages.length > 0 ? { messageWithPages: [message, ...pages].join('\n\n') } : {}
}

type RunTurn = { itemId: string; turn: AgentJournalTurnLifecycle }

/** The run's own turns, and the calls that belong to messages which joined them. */
function traceRunTurns(
  journal: Pick<AgentJournalSnapshot, 'items' | 'submissions'>,
  sent: RunTurn,
  joinedPositions: ReadonlyMap<string, number> | undefined,
  closedItsChat: boolean
) {
  const lastOutputAt = new Map<string, number>()
  for (const item of journal.items) {
    const { body, turnScope, sequence } = item
    const output =
      body.kind === 'tool-call' || (body.kind === 'message' && body.role === 'assistant')
    if (output && turnScope?.kind === 'turn' && isRootAgentJournalItem(item)) {
      lastOutputAt.set(turnScope.turnItemId, sequence)
    }
  }
  /** The journal position where the agent took the first message into each turn. -Infinity when the turn itself reports a joined message's work. */
  const joinedAt = new Map<string, number>()
  for (const s of journal.submissions) {
    const turnItemId = s.answeredInTurn?.turnItemId
    if (s.dispatchState !== 'rejected' && turnItemId) {
      // Not where it was sent: the agent can still launch its own work before it reads the message.
      const read = joinedPositions?.get(s.clientMessageId) ?? Infinity
      // With no output after it, the receipt came with the turn's end and doesn't say when that was.
      const known = read < (lastOutputAt.get(turnItemId) ?? -Infinity)
      const at = known ? read : (s.submittedSequence ?? -Infinity)
      joinedAt.set(turnItemId, Math.min(joinedAt.get(turnItemId) ?? Infinity, at))
    }
  }
  // Its words answer other requests too, so they are never this run's result.
  const isMixed = ({ itemId, turn }: RunTurn) =>
    !closedItsChat &&
    itemId !== sent.itemId &&
    turn.answeredTurnItemIds?.includes(sent.itemId) === true
  // Another message, or its work, is answered in this wake turn: the run waits for it but never posts its words.
  const isJoined = ({ itemId }: Pick<RunTurn, 'itemId'>) =>
    !closedItsChat && itemId !== sent.itemId && joinedAt.has(itemId)
  const chain = [sent]
  const runTurnIds = new Set([sent.itemId])
  const joinedLaunches = new Set<string>()
  // A helper that was already working may be working for this run once it is messaged, so all work holds.
  let messagedHelper = false
  // In the journal's order: a turn that reports a joined message's work is as private as that message.
  for (const item of journal.items) {
    const { itemId, body, sequence, turnScope } = item
    const turn = isRootAgentJournalItem(item) ? readAgentJournalTurn(body) : null
    if (turn) {
      const entry = { itemId, turn }
      const wake = turn.originTurnItemId === sent.itemId && !(closedItsChat && joinedAt.has(itemId))
      if (!wake && !isMixed(entry)) {
        continue
      }
      runTurnIds.add(itemId)
      const calls = turn.originCallIds ?? []
      const joinedCalls = calls.filter((call) => joinedLaunches.has(call))
      const unknown = joinedLaunches.size > 0 && calls.length === 0 && !isMixed(entry)
      if (joinedCalls.length > 0 || unknown) {
        joinedAt.set(itemId, -Infinity)
      }
      if (joinedCalls.length === 0 || joinedCalls.length < calls.length) {
        chain.push(entry)
      }
      continue
    }
    if (
      body.kind !== 'tool-call' ||
      turnScope?.kind !== 'turn' ||
      !runTurnIds.has(turnScope.turnItemId)
    ) {
      continue
    }
    const turnItemId = turnScope.turnItemId
    if (isJoined({ itemId: turnItemId }) && sequence > (joinedAt.get(turnItemId) ?? Infinity)) {
      if (body.callId) {
        joinedLaunches.add(body.callId)
      }
    } else if (body.name === 'SendMessage') {
      messagedHelper = true
    }
  }
  return { chain, joinedLaunches, messagedHelper, isMixed, isJoined }
}

/** Resolve a settled Turn 1 against live background work and wake turns rooted at Turn 1. */
export function resolveRunBackgroundWork(
  journal: Pick<AgentJournalSnapshot, 'cursor' | 'items' | 'submissions'>,
  sent: RunTurn,
  joinedPositions: ReadonlyMap<string, number> | undefined,
  liveWork: readonly (LiveBackgroundWorkSummary | undefined)[],
  capExpired: boolean,
  closedItsChat = false,
  readRootUsageTurn?: () => AutomationClaudeChatTurn | undefined
) {
  const { items } = journal
  const { chain, joinedLaunches, messagedHelper, isMixed, isJoined } = traceRunTurns(
    journal,
    sent,
    joinedPositions,
    closedItsChat
  )
  /** Whether any of the run's own work is named, not work a joined message started. */
  const awaited = (keys?: ReadonlySet<string>) =>
    [...(keys ?? [])].some((key) => {
      const [turnItemId, call] = key.split('\n')
      return turnItemId === sent.itemId && !(call && joinedLaunches.has(call))
    })
  const interrupted = { outcome: 'failure', message: '', interrupted: true } as const
  if (!closedItsChat && liveWork.some((work) => awaited(work?.interruptedFor))) {
    return interrupted
  }
  /** How a turn that did not succeed ends the run; null when it did, or has no such verdict. */
  const failureOf = (entry: RunTurn) => {
    const outcome = readAgentJournalTurnOutcome(entry.turn)
    // Another message taking over a joined turn is no failure of the run's work.
    const takenOver = outcome === 'superseded' && isJoined(entry)
    if (!outcome || outcome === 'success' || takenOver) {
      return null
    }
    const own = !isMixed(entry) && !isJoined(entry)
    return {
      outcome,
      // A usage limit is followed from the turn it cut, unless another message shares that turn.
      ...(own ? { turnItemId: entry.itemId } : {}),
      message: own ? runTurnMessage(items, entry.itemId, outcome) : '',
      ...(outcome === 'failure'
        ? {
            error: structuredAgentSessionTurnFailureLine(items, entry.itemId),
            providerDetail: structuredAgentSessionTurnFailureDetail(items, entry.itemId)
          }
        : {})
    }
  }
  const success = (proseOf?: typeof rootAssistantProseWithPages) => {
    let joined:
      | { unavailable: 'shared' | 'unattributed' }
      | NonNullable<ReturnType<typeof failureOf>>
      | typeof interrupted
      | undefined
    let joinedSeen = false
    for (const entry of chain.toReversed()) {
      if (entry.turn.state === 'running') {
        continue
      }
      const outcome = readAgentJournalTurnOutcome(entry.turn)
      const end = { unavailable: outcome ? ('shared' as const) : ('unattributed' as const) }
      if (isMixed(entry) && !isJoined(entry)) {
        return joined ?? end
      }
      if (isJoined(entry)) {
        // At the wait cap, unless it failed, the run still times out with its own latest text.
        if (!joinedSeen) {
          const cut = !outcome && entry.turn.state === 'interrupted'
          joined = failureOf(entry) ?? (cut ? interrupted : active ? undefined : end)
        }
        joinedSeen = true
        continue
      }
      // Only an earlier wake turn's finished answer outranks a joined turn; "Started..." does not.
      if (joined && (entry === sent || outcome !== 'success')) {
        continue
      }
      // A silent follow-up must not turn an earlier failure's partial answer into a report.
      const failure = failureOf(entry)
      if (failure) {
        return failure
      }
      const text = runTurnMessage(items, entry.itemId, 'success', proseOf)
      if (text.trim()) {
        return { outcome: 'success' as const, message: text }
      }
    }
    return joined ?? { outcome: 'success' as const, message: '' }
  }
  // The journal's order, unlike the clock, can't put work the turn started before it.
  const opened = messagedHelper ? undefined : items.find((item) => item.itemId === sent.itemId)
  const waitingSince = opened && { epoch: journal.cursor.epoch, sequence: opened.sequence }
  const active =
    chain.some((e) => e.turn.state === 'running') ||
    liveWork.some(
      (work) => hasBackgroundWorkSince(work, waitingSince, joinedLaunches) || awaited(work?.owedTo)
    )
  if (active && !capExpired) {
    return { waitingSince, joinedLaunches }
  }
  const last = chain.at(-1)!
  // Unless a run id ties it to this run, a joined turn's failure gives way to an earlier answer.
  const decides =
    chain.length > 1 && last.turn.state !== 'running' && (!isJoined(last) || isMixed(last))
  const failed = decides ? failureOf(last) : null
  if (failed) {
    return failed
  }
  const said = success()
  if (!('outcome' in said) || said.outcome !== 'success') {
    return said
  }
  // Pages only add to the run's verdict; they never replace a failure or another message's turn.
  const drawn = success(rootAssistantProseWithPages)
  const pages = 'outcome' in drawn ? pagesBeside(said.message, drawn.message) : {}
  const ended = { ...said, ...pages }
  if (active) {
    return { ...ended, backgroundTimedOut: true as const }
  }
  // A run that spans wake turns no longer has a single provable usage boundary.
  const claudeChatTurn = chain.length === 1 ? readRootUsageTurn?.() : undefined
  return claudeChatTurn ? { ...ended, claudeChatTurn } : ended
}
