// Pure envelope decoding and root-notification dispatch helpers for AcpTimelineTranslator.

import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpDialect, AcpDialectNotification, AcpTurnEnding } from '../acp-dialects/acp-dialect'
import { acpRowNotification } from '../acp-dialects/acp-update-normalization-dialect'
import type { SessionNotification, SessionUpdate } from '../generated/acp-protocol.generated'
import { acpNotificationEnvelopeSchema } from '../protocol/acp-session-events'
import type { PendingAcpFailureNotice } from './acp-provisional-failure-notices'
import type { AcpPromptTurns } from './acp-prompt-turns'
import { isAcpSubstantiveUpdate } from './acp-session-update'
import type { AcpTimelineOwnership } from './acp-timeline-ownership'
import type { AcpTurnFailures } from './acp-turn-failures'
import type { AcpTextDrop } from './acp-turn-messages'

export type DecodedAcpRootNotification = {
  standard: SessionNotification | undefined
  update: SessionUpdate | undefined
  isHistory: boolean
  opens: boolean
}

export function decodeAcpRootNotification(
  method: string,
  params: unknown,
  extension: Extract<AcpDialectNotification, { disposition: 'map' }> | undefined,
  dialect: AcpDialect,
  loading: boolean
): DecodedAcpRootNotification {
  const envelope = acpNotificationEnvelopeSchema.safeParse(params)
  const standard = method === 'session/update' ? acpRowNotification(params, dialect) : undefined
  const update = standard?.update
  const markedReplay =
    (envelope.success && envelope.data._meta?.isReplay === true) || extension?.replay === true
  const isHistory = markedReplay || (extension?.replay === undefined && loading)
  const opens =
    (update !== undefined && isAcpSubstantiveUpdate(update, dialect)) ||
    extension?.end !== undefined ||
    extension?.started === true
  return { standard, update, isHistory, opens }
}

export function resolveAcpTurnOwnership(
  options: { sessionId: string; onTextDropped?: (drop: AcpTextDrop) => void },
  ownership: AcpTimelineOwnership,
  prompts: AcpPromptTurns,
  offeredTurn: string | undefined,
  update: SessionUpdate | undefined
) {
  const { sessionId, onTextDropped } = options
  const operation = ownership.operation()
  const owner = update
    ? ownership.messages.owner(offeredTurn, update, operation.settled)
    : { turn: offeredTurn }
  // Host command IDs cannot join provider-keyed turns, even when their late frames outlive `last`.
  const settledCommand =
    owner.turn?.startsWith('compact:') === true && prompts.current?.turn !== owner.turn
  const compacting = prompts.compacting(owner.turn)
  const turn = compacting || settledCommand ? undefined : owner.turn
  const drop = ownership.messages.rejection(update, owner, sessionId, turn)
  if (drop) {
    ownership.messages.observe(owner.turn, update)
    onTextDropped?.(drop)
    return null
  }
  return { operation, owner, settledCommand, compacting, turn }
}

export function finishAcpRootNotification(input: {
  method: string
  params: unknown
  at: number
  turn: string | undefined
  compacting: ReturnType<AcpPromptTurns['compacting']>
  settledCommand: boolean
  standard: SessionNotification | undefined
  update: SessionUpdate | undefined
  extension: Extract<AcpDialectNotification, { disposition: 'map' }> | undefined
  join: ProviderTimelineJoin
  events: ProviderTimelineEvent[]
  prompts: AcpPromptTurns
  failures: AcpTurnFailures
  emitStandardUpdate: (
    entry: Pick<PendingAcpFailureNotice, 'standard' | 'at' | 'join'> & { turn: string | undefined }
  ) => ProviderTimelineEvent[]
  endTurn: (turn: string, ending: AcpTurnEnding) => ProviderTimelineEvent[]
}): ProviderTimelineEvent[] {
  const {
    method,
    params,
    at,
    turn,
    compacting,
    settledCommand,
    standard,
    update,
    extension,
    join
  } = input
  const { events, prompts, failures, emitStandardUpdate, endTurn } = input
  const frame = { turn, at, standard, update, extension, join }
  const absorbed = settledCommand ? [] : prompts.absorb(compacting, frame)
  if (absorbed) {
    return [...events, ...absorbed]
  }
  const failure = failures.resolveNotification(frame, emitStandardUpdate)
  events.push(...failure.events)
  if (failure.handled) {
    return events
  }
  const end = extension?.end
  if (end && turn) {
    if (!prompts.awaitsReply(turn, end)) {
      events.push(...endTurn(turn, { ...end, at }))
    }
    return events
  }
  if (standard) {
    return [...events, ...emitStandardUpdate({ standard, turn, at, join })]
  }
  if (method === 'session/update') {
    events.push({ type: 'provider.frame', frameKind: method, payload: params, join })
  }
  return events
}
