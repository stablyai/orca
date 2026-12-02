import * as z from 'zod'

const TurnPosition = z.object({
  launchId: z.string().min(1),
  sequence: z.number().int().positive()
})

/** A turn's lifecycle, as the turn item and the legacy status row both carry it. */
export const TurnLifecycleFields = {
  turnId: z.string(),
  state: z.string().min(1),
  // Keep newer verdicts readable; readAgentJournalTurnOutcome maps unplaceable ones to unknown.
  outcome: z.string().min(1).optional(),
  userItemId: z.string().min(1).optional(),
  startedAt: z.number().finite().positive().optional(),
  requestedAt: z.number().finite().positive().optional(),
  completedAt: z.number().finite().positive().optional(),
  actionStart: TurnPosition.optional(),
  actionEnd: TurnPosition.optional(),
  durationMs: z.number().finite().nonnegative().optional()
}
