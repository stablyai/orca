import {
  suggest,
  SUGGEST_REFUSALS,
  type SuggestInput,
  type SuggestOutcome
} from './bot-look-around-state'
import type { BotLookAroundStore } from './bot-look-around-store'

/** Saves a next step from `orca bot suggest` or the run's own tool, under the same checks. */
export function suggestFromLook(
  store: Pick<BotLookAroundStore, 'botOfLook' | 'update'>,
  sessionId: string,
  input: SuggestInput
): SuggestOutcome {
  const botId = store.botOfLook(sessionId)
  if (!botId) {
    return { ok: false, refusal: SUGGEST_REFUSALS.notALook }
  }
  return store.update(botId, (state) => {
    const next = suggest(state, sessionId, input, Date.now())
    return { state: next.state, result: next.outcome }
  })
}
