import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../../src/shared/validation/zod-salvage'

// Require an array because the cache sorts/walks it unguarded. Drop rows without name or isDirectory; salvage decorative isSymlink.
export const fileDirectoryEntriesSchema = salvagingArray(
  z.looseObject({
    name: z.string(),
    isDirectory: z.boolean(),
    isSymlink: salvagedOptional('isSymlink', z.boolean())
  })
)

// Hosts since #35115 answer a `limit` with one page; older ones ignore it and send the array above.
export const fileDirectoryPageSchema = z.looseObject({
  entries: fileDirectoryEntriesSchema,
  total: z.number().int().nonnegative(),
  hasMore: z.boolean()
})
