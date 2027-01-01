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
/** What a move called the bot's chats and the computer, its items' numbers and their events here. */
export const MovedItemIds = lazyZodSchema(() =>
  z.strictObject({
    ids: z.record(z.string(), z.string()),
    numbers: z.record(z.string(), z.number()),
    events: z.number()
  })
)
export type MovedItemIds = z.infer<typeof MovedItemIds>

/** A link to an item, as an agent writes one. */
const ITEM_LINK = /(?:\[([^[\]]*))?\]\(item:(\d+)\)/g
/** One to another bot's item, which stayed there, is words with the number it has there. */
export const moveItemLinks = (text: string, numbers: MovedItemIds['numbers']) =>
  text.replace(ITEM_LINK, (_link, title: string | undefined, number: string) => {
    const here = numbers[number]
    return here === undefined
      ? `${title ?? ']'} (item ${number})`
      : `${title === undefined ? '' : `[${title}`}](item:${here})`
  })

export type MovedItems = z.infer<typeof MovedItems>
export type MovedItemRow = MovedItems['rows']['items'][number]
