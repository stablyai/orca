import type { AgentStatusEntry } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusObservation } from '../../../../../../shared/agent-status/contracts/agent-status-observation'
import { isCommandCodeNewTurnWhileWorking } from '../../../../../../shared/agent-status/output/command-code-turn-boundary'

export type AgentConversationSource = Partial<
  Pick<
    AgentStatusEntry,
    | 'state'
    | 'stateStartedAt'
    | 'turnStartedAt'
    | 'promptInteractionKey'
    | 'prompt'
    | 'providerSession'
    | 'firstStateStartedAt'
  >
> & { observation?: AgentStatusObservation; isReplay?: boolean; identityOnly?: boolean }

export type AgentConversationContinuity = Pick<AgentStatusEntry, 'state'> &
  Partial<
    Pick<AgentStatusEntry, 'stateStartedAt' | 'turnStartedAt' | 'promptInteractionKey' | 'prompt'>
  > & {
    observation?: Pick<AgentStatusObservation, 'authorityId' | 'incarnation' | 'revision'>
  }

export function normalizedConversationPrompt(prompt: string | undefined): string | undefined {
  return prompt?.trim().replace(/\s+/g, ' ').toLowerCase().slice(0, 1024) || undefined
}

export function classifyConversationContinuity(
  previous: AgentConversationContinuity | undefined,
  source: AgentConversationSource,
  agentType: AgentStatusEntry['agentType'],
  confirmedProvider: boolean
): {
  successor: boolean
  continuity: AgentConversationContinuity | undefined
  stale?: boolean
  newTurnStartedAt?: number
} {
  if (source.identityOnly || source.observation?.kind === 'identity-only' || !source.state) {
    return { successor: false, continuity: previous }
  }
  if (!previous) {
    return {
      successor: !confirmedProvider && isBoundaryTransition(source.observation),
      continuity: continuityFrom(source, source.state)
    }
  }
  const order = compareObservations(previous.observation, source.observation)
  const clocksComparable = order !== 'incomparable'
  const turnClockAdvanced =
    clocksComparable && isLater(source.turnStartedAt, previous.turnStartedAt)
  const newTurn = turnClockAdvanced || startsNewPromptInteraction(previous, source)
  if (order === 'stale' || (!newTurn && repeatsPhase(previous, source, order))) {
    return { successor: false, continuity: previous, stale: true }
  }
  const commandCodeTurn = isCommandCodeNewTurnWhileWorking({
    agentType,
    previousState: previous.state,
    incomingState: source.state,
    previousPrompt: previous.prompt,
    incomingPrompt: source.prompt?.trim().slice(0, 1024) ?? '',
    previousPromptInteractionKey: previous.promptInteractionKey,
    incomingPromptInteractionKey: source.promptInteractionKey
  })
  const newConversationEvidence =
    order === 'new-incarnation' ||
    newTurn ||
    (!continuesTurn(previous, source, clocksComparable) &&
      (leavesDone(previous, source, clocksComparable) ||
        commandCodeTurn ||
        isBoundaryTransition(source.observation)))
  const successor = !confirmedProvider && newConversationEvidence
  const meaningful =
    successor ||
    newTurn ||
    order === 'new-incarnation' ||
    previous.state !== source.state ||
    commandCodeTurn
  if (!meaningful) {
    return { successor, continuity: previous }
  }
  return {
    successor,
    newTurnStartedAt: turnClockAdvanced ? source.turnStartedAt : undefined,
    continuity: continuityFrom(source, source.state)
  }
}

/** `unordered`: neither side was observed, so only their clocks compare. */
type ObservationOrder = 'incomparable' | 'unordered' | 'stale' | 'new-revision' | 'new-incarnation'

function compareObservations(
  before: AgentConversationContinuity['observation'],
  after: AgentStatusObservation | undefined
): ObservationOrder {
  if (!before && !after) {
    return 'unordered'
  }
  if (!before || !after || before.authorityId !== after.authorityId) {
    return 'incomparable'
  }
  if (after.incarnation > before.incarnation) {
    return 'new-incarnation'
  }
  const older =
    after.incarnation < before.incarnation ||
    (after.incarnation === before.incarnation && after.revision <= before.revision)
  return older ? 'stale' : 'new-revision'
}

function isLater(next: number | undefined, prior: number | undefined): boolean {
  return next !== undefined && prior !== undefined && next > prior
}

function startsNewPromptInteraction(
  previous: AgentConversationContinuity,
  source: AgentConversationSource
): boolean {
  return Boolean(
    source.promptInteractionKey &&
    previous.promptInteractionKey &&
    source.promptInteractionKey !== previous.promptInteractionKey
  )
}

function continuesTurn(
  previous: AgentConversationContinuity,
  source: AgentConversationSource,
  clocksComparable: boolean
): boolean {
  return Boolean(
    (clocksComparable &&
      source.turnStartedAt !== undefined &&
      source.turnStartedAt === previous.turnStartedAt) ||
    (source.promptInteractionKey && source.promptInteractionKey === previous.promptInteractionKey)
  )
}

/** A replay, or an unordered report, whose phase began no later than the one already held. */
function repeatsPhase(
  previous: AgentConversationContinuity,
  source: AgentConversationSource,
  order: ObservationOrder
): boolean {
  const kind = source.observation?.kind
  const replay = kind === 'snapshot' || (source.isReplay && kind !== 'transition')
  return Boolean(
    (order === 'unordered' || (order === 'new-revision' && replay)) &&
    source.stateStartedAt !== undefined &&
    previous.stateStartedAt !== undefined &&
    source.stateStartedAt <= previous.stateStartedAt
  )
}

function leavesDone(
  previous: AgentConversationContinuity,
  source: AgentConversationSource,
  clocksComparable: boolean
): boolean {
  return (
    previous.state === 'done' &&
    source.state !== 'done' &&
    ((!source.isReplay && source.observation?.kind !== 'snapshot') ||
      (clocksComparable && isLater(source.stateStartedAt, previous.stateStartedAt)))
  )
}

function isBoundaryTransition(observation: AgentStatusObservation | undefined): boolean {
  return Boolean(observation?.boundary && observation.kind === 'transition')
}

function continuityFrom(
  source: AgentConversationSource,
  state: AgentStatusEntry['state']
): AgentConversationContinuity {
  const { observation } = source
  return {
    state,
    ...(source.stateStartedAt !== undefined ? { stateStartedAt: source.stateStartedAt } : {}),
    ...(source.turnStartedAt !== undefined ? { turnStartedAt: source.turnStartedAt } : {}),
    ...(source.promptInteractionKey ? { promptInteractionKey: source.promptInteractionKey } : {}),
    ...(source.prompt?.trim() ? { prompt: source.prompt.trim().slice(0, 1024) } : {}),
    ...(observation
      ? {
          observation: {
            authorityId: observation.authorityId,
            incarnation: observation.incarnation,
            revision: observation.revision
          }
        }
      : {})
  }
}
