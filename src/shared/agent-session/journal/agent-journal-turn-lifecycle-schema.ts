import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'

/** A turn's lifecycle, as the turn item and the legacy status row both carry it. */
export const TurnLifecycleFields = {
  turnId: lazyZodSchema(() => z.string()),
  state: lazyZodSchema(() => z.string().min(1)),
  // Keep newer verdicts readable; readAgentJournalTurnOutcome maps unplaceable ones to unknown.
  outcome: lazyZodSchema(() => z.string().min(1).optional()),
  userItemId: lazyZodSchema(() => z.string().min(1).optional()),
  startedAt: lazyZodSchema(() => z.number().finite().positive().optional()),
  requestedAt: lazyZodSchema(() => z.number().finite().positive().optional()),
  completedAt: lazyZodSchema(() => z.number().finite().positive().optional()),
  durationMs: lazyZodSchema(() => z.number().finite().nonnegative().optional())
}
