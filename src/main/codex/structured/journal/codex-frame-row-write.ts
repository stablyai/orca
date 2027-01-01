import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalItemBody,
  AgentJournalRowAttribution,
  AgentJournalStatusItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import {
  CODEX_MODEL_REROUTE_FRAME_KIND,
  readCodexModelReroute
} from '#shared/native-chat/transcript/notices/codex-model-reroute'
import { CODEX_PLAN_UPDATED_FRAME_KIND } from '#shared/native-chat/transcript/notices/native-chat-provider-frame-summary'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { estimateStructuredAgentSessionItemBytes } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink-estimate'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'

/** A frame row to write. A terminal error row also says when its frame was received; `ifAbsent`:
 *  it repeats an error an earlier row of its turn reported, so it is written only where that row
 *  is missing (a person's Stop dropped it). */
export type CodexFrameRow = {
  body: AgentJournalStatusItem
  identity?: AgentJournalItemIdentity
  observedAt?: number
  ifAbsent?: true
}

export type CodexFrameRowPlace = {
  threadId: string
  frameTurnId: string | null
  /** Names an ordinary frame's row. */
  fallbackKey: string
  /** The journal turn a provider turn belongs to: a command's own turn when one carries it. */
  stopTurnId?: (threadId: string, providerTurnId: string) => string
  receivedAt: number
}

/** The person's Stop a failure row is checked against: its journal turn, and when it failed. */
export type CodexFailureStop = { turnId: string; endedAt: number }

export function defaultCodexFrameSchedule(run: () => void, ms: number): () => void {
  const timer = setTimeout(run, ms)
  timer.unref?.()
  return () => clearTimeout(timer)
}

export function publishCodexFrames(
  sink: StructuredAgentSessionEventSink
): CodexJournalTranslationAdmission {
  return sink.tryPublish ? sink.tryPublish() : (sink.publish(), CODEX_JOURNAL_ADMITTED)
}

/** Plan updates feed the task list; validated model switches are modeled turn notices. */
export function isUncappedCodexFrameRow(body: AgentJournalStatusItem, payload: unknown): boolean {
  const kind = body.providerFrame?.kind
  if (kind === CODEX_PLAN_UPDATED_FRAME_KIND) {
    return true
  }
  return kind === CODEX_MODEL_REROUTE_FRAME_KIND && readCodexModelReroute(payload) !== null
}

/** The turn a terminal error row reports: a failure that is not a retry notice, in a turn. */
export function codexTerminalTurnId(
  body: AgentJournalStatusItem,
  frameTurnId: string | null
): string | null {
  return body.failure && body.failure.kind !== 'providerRetrying' ? frameTurnId : null
}

function appendRow(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: AgentJournalRowAttribution
): CodexJournalTranslationAdmission {
  return sink.tryAppendItem
    ? sink.tryAppendItem(identity, body, options)
    : (sink.appendItem(identity, body, options), CODEX_JOURNAL_ADMITTED)
}

/** A refused opener has no message. Its notice is the evidence if completion replays alone. */
export function codexRefusedPromptIdentity(
  threadId: string,
  turnId: string
): AgentJournalItemIdentity {
  return {
    provider: 'orca',
    clientMessageId: `refused-prompt:codex:${JSON.stringify([threadId, turnId])}`
  }
}

/** Codex's own terminal error row for a turn of a thread. */
export function codexTerminalRowIdentity(
  threadId: string,
  turnId: string
): AgentJournalItemIdentity {
  return {
    provider: 'orca',
    clientMessageId: `terminal-failure:codex:${JSON.stringify([threadId, turnId])}`
  }
}

/** A row reporting a turn's failure, decided once, by the writer at its position: dropped when a
 *  person's Stop of that turn caused the failure (personStopDecidesFailure), and with
 *  `unlessItemId` also where that row, whose error this one repeats, shows. Everything it needs is
 *  fixed now. */
export function writeCodexFailureRow(
  sink: StructuredAgentSessionEventSink,
  identity: AgentJournalItemIdentity,
  body: AgentJournalItemBody,
  options: AgentJournalRowAttribution,
  stop: CodexFailureStop,
  unlessItemId?: string
): CodexJournalTranslationAdmission {
  if (!sink.tryReviseResolvedItem) {
    // A sink that can't decide at its writer keeps the earlier row, as before.
    return unlessItemId ? CODEX_JOURNAL_ADMITTED : appendRow(sink, identity, body, options)
  }
  const ran = unlessItemId
    ? { kind: 'literal-if-absent' as const, identity, body, absentItemId: unlessItemId }
    : { kind: 'literal' as const, identity, body }
  return sink.tryReviseResolvedItem(
    estimateStructuredAgentSessionItemBytes(identity, body),
    { kind: 'stop-decided', failure: true, ...stop, ran, stopped: null },
    options
  )
}

// Stops at a quote or backslash, so it can run on JSON.
const ADDRESS_SECRETS =
  /((?:http|ws)s?:\/\/)(?:[^\s"<>\\/?#]*@)?([^\s"<>\\?]*)(?:\?[^\s"<>\\]*[^\s"<>\\,;:.)\]}])?/gi

/** An error names the address Codex called; its user, password and query can hold a key. */
function withoutAddressSecrets(body: AgentJournalStatusItem): AgentJournalStatusItem {
  return body.failure ? JSON.parse(JSON.stringify(body).replace(ADDRESS_SECRETS, '$1$2')) : body
}

/** Writes a Codex frame's row; a terminal error row is a failure row of its journal turn, judged at
 *  the frame's receipt time, the time its turn's end uses. */
export function writeCodexFrameRow(
  sink: StructuredAgentSessionEventSink,
  attribution: AgentJournalRowAttribution,
  { body: reported, observedAt, ifAbsent, identity: named }: CodexFrameRow,
  place: CodexFrameRowPlace
): CodexJournalTranslationAdmission {
  const body = withoutAddressSecrets(reported)
  const terminalTurnId = codexTerminalTurnId(body, place.frameTurnId)
  if (!terminalTurnId) {
    const identity = named ?? {
      provider: 'orca' as const,
      clientMessageId: `provider-frame:codex:${place.fallbackKey}`
    }
    return appendRow(sink, identity, body, attribution)
  }
  const identity = codexTerminalRowIdentity(place.threadId, terminalTurnId)
  const stop = {
    turnId: place.stopTurnId?.(place.threadId, terminalTurnId) ?? terminalTurnId,
    endedAt: observedAt ?? place.receivedAt
  }
  const unlessItemId = ifAbsent ? agentJournalItemKey(identity) : undefined
  return writeCodexFailureRow(sink, identity, body, attribution, stop, unlessItemId)
}
