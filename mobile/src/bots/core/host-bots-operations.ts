import * as z from 'zod'
import { AGENT_CHAT_PERMISSION_MODES } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { BotMemberSchema, BotNotificationsSchema, BotSchema } from '#shared/bot-types'
import type { WorkspaceLineage, WorktreeLineage } from '#shared/worktree/lineage-types'
import { salvagedOptional, salvagingArray } from '#shared/validation/zod-salvage'
import { workspaceKeyOfRow } from '#shared/workspace/identity/workspace-scope'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
import { normalizeBotFolderMirror } from '#shared/bots/folders/bot-folder-mirror'
import { normalizeBotSidebarView } from '#shared/bots/sidebar/bot-sidebar-view'
import { CONNECTOR_SOURCES } from '#shared/connectors/external-conversation-link'
import { CONNECTOR_CLOUD_STATUSES } from '#shared/bots/connectors/connector-cloud-status'
import { PairedServerServersResult } from '#shared/rpc-contract/paired-server-asks-params'

// The phone's one bot shape, for the list, links and sheet. `agent` and `permissionMode` follow
// public agent lists that grow with each release, so a host's new one never drops a bot.
export const phoneBotSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string(),
  // Its handle, in what people type to ask it: `@Orca <folder>`, `bot:<folder>`.
  folder: z.string(),
  folderWorkspaceId: z.string().min(1),
  avatar: z.string().nullable(),
  avatarColor: BotSchema.shape.avatarColor,
  // A newer host's outfit this phone doesn't draw reads as none.
  avatarOutfit: BotSchema.shape.avatarOutfit,
  paused: z.boolean(),
  // The computer it is on its way to, while it takes no messages here.
  movingTo: salvagedOptional('movingTo', z.string()),
  agent: z.string(),
  permissionMode: salvagedOptional('permissionMode', z.enum(AGENT_CHAT_PERMISSION_MODES)),
  launch: BotSchema.shape.launch,
  notifications: BotNotificationsSchema,
  members: salvagingArray(BotMemberSchema),
  // Only whether each is set: an automation's events need their connector.
  slack: BotSchema.shape.slack,
  // Every Slack workspace, for its Connectors rows.
  slackApps: BotSchema.shape.slackApps,
  // A Slack setup left waiting, listed as Finish setup.
  slackPending: BotSchema.shape.slackPending,
  linear: BotSchema.shape.linear,
  linearWorkspaces: BotSchema.shape.linearWorkspaces,
  github: BotSchema.shape.github,
  discordServers: BotSchema.shape.discordServers,
  teamsCompanies: BotSchema.shape.teamsCompanies,
  telegramBots: BotSchema.shape.telegramBots,
  larkApps: BotSchema.shape.larkApps,
  pluginAccounts: BotSchema.shape.pluginAccounts,
  google: BotSchema.shape.google,
  googleAccounts: BotSchema.shape.googleAccounts,
  lookAround: BotSchema.shape.lookAround,
  tidyUp: BotSchema.shape.tidyUp,
  // The projects whose skills it loads, for Settings › Skills.
  skillProjects: salvagedOptional('skillProjects', z.array(z.string())),
  // When eligible items go stale, so the Stale group matches the desktop's.
  itemsStale: BotSchema.shape.itemsStale,
  // Where its automations run when they name no place of their own.
  runsOn: BotSchema.shape.runsOn,
  // How it works, and its host's default for both.
  codeWork: BotSchema.shape.codeWork,
  questions: BotSchema.shape.questions,
  workChoiceDefaults: BotSchema.shape.workChoiceDefaults,
  // What Activity cleared of its items, on any device.
  itemActivityMarks: BotSchema.shape.itemActivityMarks,
  itemsCleared: BotSchema.shape.itemsCleared,
  // So a wait's row in its chats says it was cancelled.
  cancelledWaits: BotSchema.shape.cancelledWaits,
  // The Home Chat, where Up next's Start puts its request.
  chatSessionId: BotSchema.shape.chatSessionId,
  // When that Home began, so its row line leaves out what finished before.
  chatStartedAt: BotSchema.shape.chatStartedAt,
  // Its offer cards' answers and the bots made from them, so a card reads how it ended.
  offerAnswers: BotSchema.shape.offerAnswers,
  acceptedOffers: BotSchema.shape.acceptedOffers,
  shares: BotSchema.shape.shares,
  shareViewer: BotSchema.shape.shareViewer,
  // The link a bot was made from, so opening that link again offers it.
  sharedFrom: BotSchema.shape.sharedFrom,
  createdAt: salvagedOptional('createdAt', z.number()),
  // Most recent first where Connect Slack lists the host's other workspaces.
  updatedAt: salvagedOptional('updatedAt', z.number())
})

export type PhoneBot = z.output<typeof phoneBotSchema>

/** What the host list draws of a bot. */
export type ListedBot = Pick<
  PhoneBot,
  'id' | 'name' | 'folderWorkspaceId' | 'avatar' | 'paused' | 'chatSessionId'
> &
  Partial<Pick<PhoneBot, 'movingTo' | 'avatarColor' | 'sharedFrom' | 'createdAt' | 'chatStartedAt'>>

/** The bot's saved state as a phone edit returns it. */
export const phoneBotReply = z.looseObject({ bot: phoneBotSchema })

// A wait as a bot row names it; a malformed one is dropped, not the bot's others.
const botWaitsSchema = z.record(
  z.string(),
  salvagingArray(z.looseObject({ label: z.string(), by: z.number().optional() }))
)

const botNeedsYouSchema = z.record(z.string(), z.number().int().nonnegative())

const listedBots = salvagingArray(phoneBotSchema)
const roster = z.custom<unknown[]>(Array.isArray).transform((rows) => {
  const bots = listedBots.parse(rows)
  return { kept: bots, incomplete: bots.length !== rows.length }
})

export const botsListRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.list-or-skip',
    method: 'bots.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bots',
      z
        .looseObject({
          bots: roster,
          botsEnabled: z.boolean(),
          // A host sharing its agent doesn't send its own setting.
          hideBotCreatedWorkspaces: z.boolean().optional(),
          // The host's Bot options; a host from before them lists in its saved order.
          botSidebarView: z.unknown().optional(),
          botSidebarFolders: z.unknown().optional(),
          // Each bot's waits still waiting, for its row's line; older hosts send none.
          waits: z.unknown().optional(),
          // Each bot's visible Needs you count; hosts before items on phones send none.
          needsYou: z.unknown().optional(),
          // When to refresh the counts, including when a snoozed item comes back.
          needsYouStaleInMs: z.number().optional().catch(undefined),
          // The host's Orca Cloud link; absent from an older host, and a newer value reads as absent.
          connectorStatus: z.enum(CONNECTOR_CLOUD_STATUSES).optional().catch(undefined),
          // Whether its Orca Cloud answers an event in its own thread; older hosts don't say.
          threadReplies: z.boolean().optional().catch(undefined),
          // Whether its Orca account has Microsoft Teams; not said where the host doesn't know, or is older.
          teams: z.boolean().optional().catch(undefined),
          // The homes of bots that another computer has now; older hosts move none.
          movedHomes: salvagingArray(z.string()).optional().catch(undefined)
        })
        // Off, the host's own sidebar lists its bot homes as ordinary folders, so the phone does too.
        .transform((listing) => ({
          enabled: listing.botsEnabled,
          bots: listing.botsEnabled ? listing.bots.kept : [],
          ...(listing.botsEnabled && listing.bots.incomplete ? { incomplete: true as const } : {}),
          hideBotCreated: listing.hideBotCreatedWorkspaces !== false,
          view: normalizeBotSidebarView(listing.botSidebarView),
          folders: normalizeBotFolderMirror(listing.botSidebarFolders),
          waits: botWaitsSchema.catch({}).parse(listing.waits ?? {}),
          needsYou: botNeedsYouSchema.catch({}).parse(listing.needsYou ?? {}),
          connectorStatus: listing.connectorStatus,
          threadReplies: listing.threadReplies === true,
          ...(listing.teams === undefined ? {} : { teams: listing.teams }),
          ...(listing.movedHomes?.length ? { movedHomes: listing.movedHomes } : {}),
          ...(listing.needsYouStaleInMs !== undefined
            ? { needsYouChangeInMs: listing.needsYouStaleInMs }
            : {})
        }))
    )
  })
)

function hasStrings(keys: readonly string[]): (value: unknown) => boolean {
  const shape = z.looseObject(Object.fromEntries(keys.map((key) => [key, z.string()])))
  return (value) => shape.safeParse(value).success
}

// The fields the shared resolver reads; it validates the edges itself.
const workspaceLineageSchema = z.custom<WorkspaceLineage>(
  hasStrings(['childWorkspaceKey', 'parentWorkspaceKey', 'origin'])
)
const worktreeLineageSchema = z.custom<WorktreeLineage>(
  hasStrings(['worktreeId', 'worktreeInstanceId', 'parentWorktreeId', 'parentWorktreeInstanceId'])
)

function salvagingRecord<T>(entry: z.ZodType<T>) {
  return z.record(z.string(), z.unknown()).transform((raw) => {
    const kept: Record<string, T> = {}
    for (const [key, value] of Object.entries(raw)) {
      const parsed = entry.safeParse(value)
      if (parsed.success) {
        kept[key] = parsed.data
      }
    }
    return kept
  })
}

export const workspaceLineageRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'worktree.lineage-or-skip',
    method: 'worktree.lineageList',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'lineage',
      z.looseObject({
        lineage: salvagingRecord(worktreeLineageSchema),
        workspaceLineage: salvagingRecord(workspaceLineageSchema)
      })
    )
  })
)

export const botAvatarRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.avatar-or-skip',
    method: 'bots.avatar.read',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-avatar', z.looseObject({ png: z.string().nullable() }))
  })
)

/** The host-wide Up next count route. */
export const botUpNextUnseenRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.upNext.unseen-or-skip',
    method: 'bots.upNext.unseen',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-up-next-unseen',
      z.looseObject({ unseen: z.record(z.string(), z.number().nonnegative()) })
    )
  })
)

const ids = () => salvagingArray(z.string()).catch([])
// Each part salvaged on its own: one the phone can't read leaves out nothing, as an older host's.
const botOthersWorkSchema = z.looseObject({
  chatIds: ids(),
  paneKeys: ids(),
  dispatchIds: ids(),
  automationIds: ids(),
  workspaces: salvagingArray(
    z.looseObject({
      key: z.string().transform((key) => workspaceKeyOfRow(key)),
      environmentId: z.string().optional().catch(undefined)
    })
  ).catch([])
})

// A chat the line can't read is dropped, not the bot's others.
const botOwnChatSchema = z.looseObject({ paneKey: z.string(), title: z.string() })

/** Each bot's own side chats, for its row's line; an older host skips it. */
export const botOwnChatsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chats.own-or-skip',
    method: 'bots.chats.own',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-own-chats',
      z.looseObject({
        chats: z.record(z.string(), salvagingArray(botOwnChatSchema)),
        // Other people's work, which the status leaves out; absent from an older host.
        othersWork: z.record(z.string(), botOthersWorkSchema).optional().catch(undefined)
      })
    )
  })
)

// A chat the list can't read is dropped, not the bot's others.
const botChatRowSchema = z.looseObject({
  id: z.string().min(1),
  title: z.string().nullable(),
  lastActivityAt: z.number(),
  lastAsked: z.string().nullable(),
  lastSaid: z.string().nullable(),
  home: z.boolean(),
  self: z.boolean(),
  closed: z.boolean(),
  reason: z.enum(['ended', 'other-host', 'unverifiable']).optional()
})

/** One bot's chats as `@` offers them, read as `callerSessionId` so that chat is marked. */
export const botChatsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.chats-or-skip',
    method: 'bots.chats',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('bot-chats', z.looseObject({ chats: salvagingArray(botChatRowSchema) }))
  })
)

/** Paired servers known to a host, for cross-host `@` mentions; older hosts skip it. */
export const pairedServerAsksServersRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'paired-server-asks.servers-or-skip',
    method: 'pairedServerAsks.servers',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('paired-server-asks-servers', PairedServerServersResult)
  })
)

// What a bot row's line reads of a thread's link; a link it can't read is dropped, not its folder.
const botRowLinkSchema = z.looseObject({
  source: z.enum(CONNECTOR_SOURCES),
  appName: z.string().optional(),
  externalId: z.string().optional(),
  bot: z.object({ botId: z.string(), kind: z.enum(['bot', 'bot-chat']) }).optional(),
  sessionId: z.string(),
  paneKey: z.string(),
  title: z.string().optional(),
  place: z.string().optional(),
  lastTurn: z.enum(['conversation', 'orca']).optional()
})

/** Each folder's thread links, for its bot row's line: which panes are its threads, and where. */
export const botHomeLinksRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'folderWorkspace.bot-links-or-skip',
    method: 'folderWorkspace.list',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'bot-home-links',
      z
        .looseObject({
          folderWorkspaces: salvagingArray(
            z.looseObject({
              id: z.string(),
              externalConversations: salvagingArray(botRowLinkSchema).optional()
            })
          )
        })
        .transform(({ folderWorkspaces }) =>
          Object.fromEntries(
            folderWorkspaces.flatMap((folder) =>
              folder.externalConversations?.length
                ? [[folder.id, folder.externalConversations] as const]
                : []
            )
          )
        )
    )
  })
)
