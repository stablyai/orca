import type { AgentHookEventPayload, HostTurnRecord } from '../listener-event'
import { isNewTurnEvent, isTurnEndEvent } from '../provider-event-routing'
import { readString } from '../tool-input-preview'
import type { AgentHookSource } from '../transport/agent-hook-relay'
import { agentMainAgentVerdict } from '../../agent-status/lifecycle/agent-main-agent-verdict'
import { agentReportsStopHookContinuation } from '../../agent-status/lifecycle/agent-stop-hook-continuation'
import {
  pickHostTurnEnd,
  type HostTurnEndFacts
} from '../../agent-status/contracts/agent-status-types'

type TurnEndTimingRow = Pick<
  AgentHookEventPayload,
  'turnEndedAt' | 'turnEndDisposition' | 'payload' | 'hostTurn'
>

type HostTurnEnd = HostTurnEndFacts & { hostTurn?: HostTurnRecord }

// No verified opener or native key exists for a seeded turn.
const UNOPENED_TURN = 'seed'

/** The hook body's turn facts the host folds into its turn record; in-process only. */
export function readHostTurnSignals(
  source: AgentHookSource,
  hookPayload: Record<string, unknown>,
  promptInteractionKey: string | undefined
): Pick<AgentHookEventPayload, 'stopHookActive' | 'nativeTurnKey'> {
  // Native keys distinguish new turns from redelivery when no prompt hook ran (Codex mail/Command Code).
  const nativeTurnKey =
    source === 'codex'
      ? readString(hookPayload, 'turn_id')
      : source === 'command-code'
        ? promptInteractionKey
        : undefined
  return {
    ...(hookPayload.stop_hook_active === true && agentReportsStopHookContinuation(source)
      ? { stopHookActive: true }
      : {}),
    ...(nativeTurnKey ? { nativeTurnKey } : {})
  }
}

// Why: a settled cancellation ends the open turn, so that turn's late end is a repeat, not an end.
function endsTurnByCancellation(row: TurnEndTimingRow | undefined): boolean {
  return (
    row?.payload.state === 'done' &&
    row.turnEndDisposition === undefined &&
    agentMainAgentVerdict(row.payload) === 'cancellation'
  )
}

export function isTurnEndedAt(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

type LiveRootEvent = AgentHookEventPayload & { source: AgentHookSource }

/** An event the agent's own main session sent itself, as opposed to a helper's or a session notice. */
function isLiveRootEvent(event: AgentHookEventPayload): event is LiveRootEvent {
  return (
    event.source !== undefined &&
    event.toolAgentId === undefined &&
    event.providerSessionOnly !== true
  )
}

function resolveOwner(
  previous: HostTurnRecord | undefined,
  event: LiveRootEvent
): { owner: string; replaced: boolean } {
  const anonymous = `${event.source}:`
  const sessionId = event.providerSession?.id
  if (!sessionId) {
    // Why: an event that names no session belongs to whichever session of this agent is current.
    return previous?.owner.startsWith(anonymous)
      ? { owner: previous.owner, replaced: false }
      : { owner: anonymous, replaced: previous !== undefined }
  }
  const owner = `${anonymous}${sessionId}`
  return {
    owner,
    replaced: previous !== undefined && previous.owner !== owner && previous.owner !== anonymous
  }
}

/** The turn record after an event of the main session: whose it is, and which turn is open. */
function advanceHostTurn(
  previous: HostTurnRecord | undefined,
  event: LiveRootEvent,
  at: number
): HostTurnRecord {
  const { owner, replaced } = resolveOwner(previous, event)
  const record: HostTurnRecord =
    !previous || replaced
      ? { owner, currentTurnKey: UNOPENED_TURN }
      : previous.owner === owner
        ? previous
        : { ...previous, owner }
  if (event.nativeTurnKey) {
    return { ...record, currentTurnKey: `turn:${event.nativeTurnKey}` }
  }
  return isNewTurnEvent(event.source, event.hookEventName) && event.payload.sessionBoundary !== true
    ? { ...record, currentTurnKey: `opened:${at}` }
    : record
}

/** Whether the main session's own end of a turn is a new end, a repeat, or cannot be told. */
function judgeTurnEnd(
  record: HostTurnRecord,
  event: LiveRootEvent,
  shown: HostTurnEndFacts,
  at: number
): HostTurnEnd {
  const completed = record.completed
  const sameTurn = completed?.turnKey === record.currentTurnKey
  if (event.stopHookActive === true || (!sameTurn && record.currentTurnKey !== UNOPENED_TURN)) {
    const endedAt = Math.max(at, (completed?.endedAt ?? 0) + 1)
    return {
      turnEndedAt: endedAt,
      turnEndDisposition: 'identified',
      hostTurn: { ...record, completed: { turnKey: record.currentTurnKey, endedAt } }
    }
  }
  // With native identity and continuation support, an unflagged same-turn Stop is a duplicate.
  if (
    completed &&
    sameTurn &&
    event.nativeTurnKey &&
    agentReportsStopHookContinuation(event.source)
  ) {
    return { turnEndedAt: completed.endedAt, turnEndDisposition: 'identified', hostTurn: record }
  }
  return {
    ...(shown.turnEndedAt !== undefined ? { turnEndedAt: shown.turnEndedAt } : {}),
    turnEndDisposition: 'ambiguous',
    hostTurn: record
  }
}

/** The end an already-derived or replayed row shows. */
function restatedTurnEnd(
  previous: TurnEndTimingRow | undefined,
  event: AgentHookEventPayload,
  shown: HostTurnEndFacts
): HostTurnEndFacts {
  if (event.payload.state !== 'done') {
    return {}
  }
  // An inferred cancel that shows no end keeps showing none.
  const shownWithoutEnd =
    previous?.payload.state === 'done' && previous.turnEndDisposition === undefined
  return event.turnEndDisposition !== undefined && !shownWithoutEnd ? pickHostTurnEnd(event) : shown
}

/** Shared host turn-end derivation: native opaque keys or prompt openers advance turns; unused live root ends or verified Stop continuations mint. Same-turn repeats are duplicates only with native keys plus continuation support; ambiguous ends never mint. Replays/retries/reminders restate the current done segment. */
export function reduceHostTurnEnd(
  previous: TurnEndTimingRow | undefined,
  event: AgentHookEventPayload,
  at: number,
  canMint: boolean
): HostTurnEnd {
  const shown = previous?.payload.state === 'done' ? pickHostTurnEnd(previous) : {}
  if (!canMint || event.isReplay === true || event.turnEndDisposition !== undefined) {
    return {
      ...restatedTurnEnd(previous, event, shown),
      ...(previous?.hostTurn ? { hostTurn: previous.hostTurn } : {})
    }
  }
  const record = isLiveRootEvent(event)
    ? advanceHostTurn(previous?.hostTurn, event, at)
    : previous?.hostTurn
  if (event.payload.state !== 'done') {
    return record ? { hostTurn: record } : {}
  }
  if (!record) {
    return shown
  }
  if (
    isLiveRootEvent(event) &&
    event.payload.sessionBoundary !== true &&
    isTurnEndEvent(event.source, event.hookEventName)
  ) {
    return judgeTurnEnd(record, event, shown, at)
  }
  if (record.completed?.turnKey !== record.currentTurnKey && endsTurnByCancellation(event)) {
    const completed = { turnKey: record.currentTurnKey, endedAt: at }
    return { ...shown, hostTurn: { ...record, completed } }
  }
  return { ...shown, hostTurn: record }
}
