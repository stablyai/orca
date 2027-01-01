import * as z from 'zod'
import { BotOwnerLeft } from '#shared/bots/sharing/bot-share-role'
import { SHARED_BOT_HELD_STATES } from '#shared/bots/shared-with-me/shared-bot-hosts'

// The agents shared with the page's computer's account, as this phone reaches them. The shell serves
// the watch itself, as it serves their calls: their link and held messages now and on each change. The
// verb sends a refused message again; its grant is also how a page knows the shell serves the watch.
export const BRIDGE_SHARED_AGENTS_VERB = 'native.sharedagents.act'
export const SHARED_AGENTS_WATCH_METHOD = 'sharedAgents.phone.watch'

export const sharedAgentsParamsSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('sendAgain'),
    environmentId: z.string().min(1).max(128),
    clientMessageId: z.string().min(1).max(128)
  }),
  // Home's: read the computer's shares again, and accept or decline one offered to its account.
  z.strictObject({ action: z.literal('follow') }),
  z.strictObject({
    action: z.literal('answer'),
    shareId: z.string().min(1).max(128),
    accept: z.boolean()
  })
])

const heldSchema = z.object({
  clientMessageId: z.string(),
  sessionId: z.string(),
  text: z.string(),
  attachments: z.array(z.string()),
  sentAt: z.number(),
  state: z.enum(SHARED_BOT_HELD_STATES)
})

const sharedAgentViewSchema = z.object({
  environmentId: z.string(),
  shareId: z.string(),
  botId: z.string(),
  botName: z.string(),
  ownerName: z.string(),
  link: z.enum(['live', 'connecting', 'offline', 'unpaired']),
  holds: z.boolean(),
  held: z.array(heldSchema),
  /** Absent from an older shell. */
  ownerLeaving: BotOwnerLeft.optional().catch(undefined)
})

export const sharedAgentsResultSchema = z.strictObject({ sent: z.boolean() })

/** Each event of the watch. */
export const sharedAgentsWatchEventSchema = z.object({
  hosts: z.array(sharedAgentViewSchema),
  /** Absent from an older shell. */
  requests: z.array(z.unknown()).optional(),
  /** Why an agent is no longer shared, where known; absent from an older shell. */
  ended: z
    .array(z.object({ environmentId: z.string(), ownerLeft: BotOwnerLeft }))
    .optional()
    .catch(undefined)
})
