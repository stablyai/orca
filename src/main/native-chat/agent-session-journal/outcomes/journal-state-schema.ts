import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '#shared/schema/lazy-zod-schema'
import type { JournalReducerState } from '../projection/journal-reducer'
import { outcomeFormat1Fields } from './journal-outcome-format-1'
import { outcomeFormat3PauseMarks } from './journal-outcome-format-3'
import { inputEntrySchema, inputCardSchema } from './journal-outcome-format-2'

// Every reducer key needs an explicit stored representation in the format this build writes.
export const fields = {
  ...outcomeFormat1Fields,
  queuePauseMarks: outcomeFormat3PauseMarks,
  inputEntries: lazyZodSchema(() =>
    z.array(z.tuple([z.string().min(1), unwrapLazyZodSchema(inputEntrySchema)]))
  ),
  inputCards: lazyZodSchema(() =>
    z.array(z.tuple([z.string().min(1), unwrapLazyZodSchema(inputCardSchema)]))
  ),
  itemLaunchAccounts: lazyZodSchema(() =>
    z.array(z.tuple([z.string().min(1), z.unknown()])).optional()
  )
} satisfies Record<Exclude<keyof JournalReducerState, 'inputs' | 'queries'>, z.ZodType>
