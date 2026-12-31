// A moved bot's look-around record: its suggestions, the titles the owner dismissed (so the new bot
// doesn't suggest them again), when the owner last saw Up next, and where memory tidy-up got to.
// The runs stay: their chats are on the old computer, and the new bot looks on its own schedule.
import type * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { BotLookSchema } from '../look-around/bot-look-around-store'
import type { BotLookState } from '../look-around/bot-look-around-state'

export const BotMoveLookAroundSchema = lazyZodSchema(() =>
  BotLookSchema.pick({ suggestions: true, dismissals: true, seenAt: true }).extend({
    tidyUp: BotLookSchema.shape.tidyUp
      .unwrap()
      .omit({ runs: true, pastSessionIds: true })
      .optional()
  })
)
export type BotMoveLookAround = z.infer<typeof BotMoveLookAroundSchema>

/** What the package carries of the old bot's record. */
export function botMoveLookAround(state: BotLookState): BotMoveLookAround {
  const { runs: _runs, pastSessionIds: _past, ...tidyUp } = state.tidyUp ?? { runs: [] }
  return {
    suggestions: state.suggestions,
    dismissals: state.dismissals,
    ...(state.seenAt !== undefined ? { seenAt: state.seenAt } : {}),
    ...(state.tidyUp ? { tidyUp } : {})
  }
}

/** The new bot's record with the carried one laid in; its own runs, if any, stay. */
export function withBotMoveLookAround(
  state: BotLookState,
  carried: BotMoveLookAround
): BotLookState {
  return {
    ...state,
    suggestions: [...carried.suggestions, ...state.suggestions],
    dismissals: [...carried.dismissals, ...state.dismissals],
    ...(carried.seenAt !== undefined ? { seenAt: carried.seenAt } : {}),
    ...(carried.tidyUp
      ? { tidyUp: { ...state.tidyUp, ...carried.tidyUp, runs: state.tidyUp?.runs ?? [] } }
      : {})
  }
}
