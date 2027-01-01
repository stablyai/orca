import { z } from 'zod'
import type { JournalReducerState } from '../projection/journal-reducer'
import { createOutcomeFormat1Fields } from './journal-outcome-format-1'
import { outcomeFormat3PauseMarks } from './journal-outcome-format-3'
import { inputEntrySchema, inputCardSchema } from './journal-outcome-format-2'

// Every reducer key needs an explicit stored representation in the format this build writes.
export function fields() {
  return {
    ...createOutcomeFormat1Fields(),
    queuePauseMarks: outcomeFormat3PauseMarks,
    inputEntries: z.array(z.tuple([z.string().min(1), inputEntrySchema])),
    inputCards: z.array(z.tuple([z.string().min(1), inputCardSchema])),
    itemLaunchAccounts: z.lazy(() => z.array(z.tuple([z.string().min(1), z.unknown()])).optional())
  } satisfies Record<Exclude<keyof JournalReducerState, 'inputs' | 'queries'>, z.ZodType>
}
