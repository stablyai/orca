// A moving bot's items as they are sent. Apart from what reads and writes them, which runs in the worker.
import { z } from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'

export const MovedItems = lazyZodSchema(() => {
  const rows = z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
  return z.strictObject({
    version: z.number(),
    rows: z.strictObject({
      items: rows,
      item_events: rows,
      item_links: rows,
      bot_pr_watches: rows,
      item_slack_intents: rows
    })
  })
})
export type MovedItems = z.infer<typeof MovedItems>
export type MovedItemRow = MovedItems['rows']['items'][number]
