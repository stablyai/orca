import * as z from 'zod'
import { salvagedOptional, salvagingArray } from '../../../../../src/shared/validation/zod-salvage'

// Rows need what the list and workspace link read unguarded; a bad row drops without losing the rest.
const giteaWorkItemRow = z.looseObject({
  id: z.number().finite(),
  type: z.enum(['issue', 'pull']),
  number: z.number().int().positive(),
  title: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  url: z.string(),
  updatedAt: z.string(),
  createdAt: salvagedOptional('createdAt', z.string()),
  draft: salvagedOptional('draft', z.boolean()),
  author: salvagedOptional('author', z.looseObject({ login: z.string() }))
})

export type GiteaWorkItemRow = z.output<typeof giteaWorkItemRow>

export const giteaWorkItemListSchema = salvagingArray(giteaWorkItemRow)
