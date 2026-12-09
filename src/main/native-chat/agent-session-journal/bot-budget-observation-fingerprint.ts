import type {
  BotBudgetTokenCounts,
  BotBudgetUsageObservation
} from '../../../shared/bots/bot-daily-budget'

const counts = (tokens: BotBudgetTokenCounts) => [
  tokens.input,
  tokens.cachedInput,
  tokens.cacheWrite,
  tokens.cacheWrite1h,
  tokens.output
]

export function botBudgetObservationFingerprint(observation: BotBudgetUsageObservation): string {
  const identity = [observation.mode, observation.turnItemId, observation.model]
  if (observation.mode === 'incomplete' || observation.mode === 'complete') {
    return JSON.stringify(identity)
  }
  return JSON.stringify(
    observation.mode === 'checkpoint'
      ? [...identity, observation.costMicrousd, observation.resultIndex, observation.complete]
      : [
          ...identity,
          counts(observation.tokens),
          observation.lastTokens ? counts(observation.lastTokens) : null,
          observation.complete === true
        ]
  )
}
