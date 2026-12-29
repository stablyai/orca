import { z } from 'zod'

// Every route is POST except hello and a bot's avatar (PUT), a bot's Slack state (GET) and the DELETEs, with `Authorization: Bearer <connector token>`: the 5-minute
// token Orca's auth service mints for a signed-in machine. The machine is that token's (sub, mid), the
// user and the per-install machine id. A 401 means fetch a new token and try again.
export const CONNECTOR_PATHS = {
  hello: '/v1/connector/hello',
  poll: '/v1/connector/poll',
  acks: '/v1/connector/acks',
  events: '/v1/connector/events',
  replies: '/v1/connector/replies',
  // POST one shared verb a bot takes in a source (action-messages.ts), or asks what it can take.
  actions: '/v1/connector/actions',
  // POST host-only sync of a bot item's Slack question card cycle (item-ask-messages.ts).
  itemAsks: '/v1/connector/item-asks',
  // DELETE `${slackGrants}/<team id>` forgets one.
  slackGrants: '/v1/connector/slack/grants',
  // `${bots}/<bot id>/shares/<share id>`: PUT `…/offer` answers a teammate's accept; PUT and DELETE
  // `…/devices/<device id>` install and remove a teammate's phone's share credential (share-messages.ts).
  // `${bots}/<bot id>/teams`: GET its Teams state in each company; POST `…/teams/setup` starts one;
  // DELETE `…/teams/<company id>` cancels or disconnects it (teams-messages.ts).
  // `${bots}/<bot id>/slack`: GET its Slack state, DELETE its install. POST `…/slack/apps` creates
  // or resumes its Slack app and answers the link that installs it. GET `…/slack/members?q=` lists
  // the installed app's workspace's full members whose names match, for the bot's Who can ask;
  // `&includeBots=1` also lists the workspace's other Orca bots as apps (automation from= lookups).
  // POST `…/posts` posts as the bot. PUT `…/avatar` sets the bot's picture, which its app's icon follows.
  // POST `…/linear/comments` comments on a Linear issue as the bot.
  bots: '/v1/connector/bots',
  // PUT one page of a machine's bots (hello-messages.ts), from a cloud listing `bots.pages`.
  botPages: '/v1/connector/bot-pages',
  // POST `${linear}/connect` starts a one-trip sign-in (connect-messages.ts) and
  // `…/connect/redeem` links whom it proved; GET `…/state` lists the linked workspaces; DELETE
  // `…/workspaces/<id>` unlinks.
  // GET `…/workspaces/<id>/members?q=` finds its members by name; PUT `…/workspaces/<id>/default-bot`
  // sets the bot the user's requests there go to.
  linear: '/v1/connector/linear',
  // POST `${github}/connect` and `…/connect/redeem`, as for Linear. GET `${github}/state`; DELETE
  // `…/link` unlinks; PUT `…/default-bot` sets the bot the user's requests go to; GET
  // `…/users?q=<username>` finds a GitHub user by exact login, for a bot's Who can ask.
  github: '/v1/connector/github',
  // POST `${slack}/connect` and `…/connect/redeem`: Sign in with Slack links the person there
  // (connect-messages.ts).
  slack: '/v1/connector/slack',
  // POST `${discord}/connect` and `…/connect/redeem` (connect-messages.ts) link a Discord user;
  // POST `…/install` starts a server install; GET `…/state` and `…/guilds`; POST
  // `…/guilds/<id>/join`; PUT `…/default-bot` and `…/guilds/<id>/default-bot`; GET
  // `…/guilds/<id>/people?q=`; DELETE `…/guilds/<id>` disconnects.
  discord: '/v1/connector/discord',
  // POST `${teams}/connect` and `…/connect/redeem` (connect-messages.ts) link a Microsoft work
  // account; the redeem also ends a setup.
  teams: '/v1/connector/teams',
  // GET lists the account's pending access requests; POST `…/redeem` opens one from its link; POST
  // `…/<request id>/decision` closes one.
  accessRequests: '/v1/connector/access-requests',
  // GET lists the account's linked people across sources (ConnectorLinksResponseSchema);
  // DELETE `${links}/<source>/<workspace id>/<user id>` unlinks one of its own: 204, or 404 not_linked.
  links: '/v1/connector/links',
  // A teammate's Orca, for bots shared with its account (share-messages.ts): GET `${shares}/mine`; POST
  // `…/<share id>/accept` (202 queued) and `…/<share id>/decline` (200 declined); POST and GET
  // `…/<share id>/messages` hold a message and read held states.
  // The messages routes also take a phone's `Bearer <share credential>` in place of a connector token.
  shares: '/v1/shares',
  // The account's computers, for its signed-in phones (computer-messages.ts). By a computer: PUT and
  // DELETE `${computers}/this`; PUT `…/opens/<request id>`. By a phone: GET `${computers}`; POST
  // `…/<computer id>/open`; GET `…/opens/<request id>`.
  computers: '/v1/computers'
} as const

export const CONNECTOR_ERROR_CODES = [
  'invalid_token',
  'hello_required',
  // A hello's botPages named a page the cloud doesn't hold: stage them all again.
  'bot_pages_missing',
  'request_too_large',
  'client_too_old',
  'not_this_hosts_thread',
  // Slack refused the config token, or the account has none for that workspace: paste a new one.
  'grant_expired',
  'slack_unavailable',
  // No bot by that id among the account's machines' hellos.
  'unknown_bot',
  // The bot's app lives in another Slack workspace than the one asked for.
  'wrong_workspace',
  // Slack refused to create or configure the app; the message says why.
  'slack_refused',
  // The bot has no Slack install to read its workspace through.
  'not_installed',
  // A links DELETE named no link of the caller's.
  'not_linked',
  // Account is not enabled for Discord under the active rollout switch.
  'discord_not_allowed',
  // Active Discord server installs reached the configured cap.
  'discord_capacity_reached',
  // Discord API could not be reached or returned a transient failure.
  'discord_unavailable',
  // Account is not connected to the named server.
  'not_connected',
  // Linked user is not a member of the named workspace or server.
  'not_a_member',
  // Account is not enabled for Teams under the active rollout switch.
  'teams_not_allowed',
  // Microsoft could not be reached or returned a transient failure.
  'teams_unavailable'
] as const
export type ConnectorErrorCode = (typeof CONNECTOR_ERROR_CODES)[number]

// Codes stay open so an older machine reads a newer one as a plain failure.
export const ConnectorErrorResponseSchema = z.object({ error: z.string().min(1) })

// Sources a person links to their Orca account; a source a newer cloud adds is skipped, not refused.
export const CONNECTOR_LINK_SOURCES = ['slack', 'github', 'linear', 'discord', 'teams'] as const
export type ConnectorLinkSource = (typeof CONNECTOR_LINK_SOURCES)[number]

export const ConnectorLinkSchema = z.object({
  source: z.enum(CONNECTOR_LINK_SOURCES),
  workspaceId: z.string().min(1),
  // '' for GitHub and Discord, whose linked people are not scoped to a workspace, and for Teams.
  workspaceName: z.string(),
  userId: z.string().min(1),
  // The GitHub login, or the person's display name in Slack, Linear or Discord. '' for Teams: the
  // cloud keeps no name of theirs or their company's.
  name: z.string(),
  linkedAt: z.number().int().nonnegative()
})

// Several per source, oldest first in each.
export const ConnectorLinksResponseSchema = z.object({
  links: z
    .array(z.unknown())
    .transform((links) => links.flatMap((link) => ConnectorLinkSchema.safeParse(link).data ?? []))
})

export type ConnectorLink = z.infer<typeof ConnectorLinkSchema>
export type ConnectorLinksResponse = z.infer<typeof ConnectorLinksResponseSchema>
