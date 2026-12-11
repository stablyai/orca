import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import {
  botHome,
  withBotHome,
  type BotHomeOf,
  type BotHomePointer
} from '../../shared/bots/bot-home-of'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { readBotHomePicture } from './bot-avatar-revision'
import {
  pendingBotAgentMigrations,
  type BotAutomationAgentSyncResult
} from './bot-automation-agent-sync'
import { type BotHomeFilesystem, botHomeFolder, writeBotHome } from './bot-home'
import type { BotsHomeCreateInput } from './bot-home-workspace'

/** Where a new bot came from, kept on its record. */
export type BotOrigin = Partial<Pick<Bot, 'sharedFrom' | 'templateId'>>

export type BotControllerDependencies = {
  getStore: () => RuntimeStore | null
  /** A bot record was saved or removed; `catalogChanged` when its home workspace was added, renamed
   *  or removed with it, which the project catalog also announces. */
  notifyBotsWritten: (catalogChanged: boolean) => void
  /** The project-group controller's own create, so path checks match any folder workspace's. */
  createFolderWorkspace: (input: BotsHomeCreateInput) => Promise<FolderWorkspace>
  /** Ends the work held in the workspace (terminals, agent status) before it is forgotten. */
  deleteFolderWorkspace: (folderWorkspaceId: string) => Promise<unknown>
  /** Removes the automations that run as the bot, as their own delete does. */
  deleteBotAutomations: (botId: string) => Promise<void>
  /** Saved on another agent: its automations that follow it, or are pinned to the old ones, move
   *  to follow the bot's new agent, model and effort; reports how many pins moved and how many
   *  writes failed. */
  botAgentChanged?: (
    bot: Bot,
    previousAgents: readonly Bot['agent'][]
  ) => Promise<BotAutomationAgentSyncResult>
  /** Takes the bot out of every group room, as removing it from each would. */
  leaveBotGroups?: (botId: string) => Promise<void>
  botsRoot: () => string
  /** App-owned folder for the bots' drawn Slack icons, outside their homes. */
  slackIconsRoot: () => string
  filesystem: BotHomeFilesystem
  /** The Orca account signed in now, recorded on the links a bot gets. */
  accountUserId?: () => string | null
  /** Drops what this host keeps for a bot outside its record (its Look around), once it is deleted;
   *  the delete answers after it, so teammates' devices are ended by then. */
  forgetBot?: (botId: string) => Promise<void>
}

export type BotEdit = BotHostUpdates | ((bot: Bot) => BotHostUpdates | null)
export type BotAllocationCheckpoint = (draft: Bot) => Promise<void>
type OfferStorage = Pick<
  RuntimeStore,
  | 'getBotOfferRow'
  | 'saveBotOfferRow'
  | 'saveBotOfferDraft'
  | 'flushPendingOrThrowAsync'
  | 'getBotsIncludingPending'
>

export type BotStore = Required<
  Pick<
    RuntimeStore,
    | 'getBots'
    | 'saveBot'
    | 'removeBot'
    | 'getProjectGroups'
    | 'createProjectGroup'
    | 'getFolderWorkspaces'
    | 'updateFolderWorkspace'
  >
> &
  OfferStorage

export type BotOfferStore = BotStore & Required<OfferStorage>

export function requireBotOfferStore(store: BotStore): asserts store is BotOfferStore {
  if (
    !store.getBotOfferRow ||
    !store.saveBotOfferRow ||
    !store.saveBotOfferDraft ||
    !store.flushPendingOrThrowAsync ||
    !store.getBotsIncludingPending
  ) {
    throw new Error('runtime_unavailable')
  }
}

// Its home folder is already made or gone on disk, so the record must not wait out the save debounce: a
// quit or crash inside it would bring back a deleted bot, or lose a new one's record beside its folder.
export async function persistBotStore(store: BotStore): Promise<void> {
  await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false })
}

export async function saveBotChatSession(
  store: BotStore,
  botId: string,
  chatSessionId: string
): Promise<Bot> {
  const bot = requireStoredBot(store, botId)
  const next = { ...bot, chatSessionId, updatedAt: Date.now() }
  store.saveBot(next)
  // Recovery must find the same Home when its kickoff outlived a lost reply or restart.
  if (bot.remoteOfferKickoff && bot.firstRun) {
    await persistBotStore(store).catch((error: unknown) => {
      store.saveBot(bot)
      throw error
    })
  }
  return next
}

function isBotStore(store: RuntimeStore | null): store is RuntimeStore & BotStore {
  return Boolean(
    store?.getBots &&
    store.saveBot &&
    store.removeBot &&
    store.getProjectGroups &&
    store.createProjectGroup &&
    store.getFolderWorkspaces &&
    store.updateFolderWorkspace
  )
}

export function requireBotStore(store: RuntimeStore | null): BotStore {
  if (!isBotStore(store)) {
    throw new Error('runtime_unavailable')
  }
  return store
}

export async function saveBotHomeChange(
  deps: { filesystem: BotHomeFilesystem; botsRoot: () => string },
  store: BotStore,
  botId: string,
  of: BotHomeOf,
  pointer: BotHomePointer,
  agent?: BotAgent
): Promise<{ previous: Bot; next: Bot }> {
  const bot = requireStoredBot(store, botId)
  const previousHome = botHome(bot, of)
  const agentChanged = of === 'owner' && agent !== undefined && agent !== bot.agent
  const home = agentChanged ? await readBotHomePicture(deps, bot) : null
  const base = home ? home.bot : bot
  const pendingFrom = agentChanged ? pendingBotAgentMigrations(base, agent) : []
  const updatedBot = agentChanged
    ? {
        ...botOnSetup(base, { agent }),
        ...(pendingFrom.length > 0 ? { migratingAutomationsFrom: pendingFrom } : {})
      }
    : base
  const next: Bot = {
    ...updatedBot,
    ...withBotHome(updatedBot, of, pointer),
    updatedAt: Date.now()
  }
  if (home?.known) {
    await writeBotHome(deps.filesystem, botHomeFolder(next, deps.botsRoot()), next)
  }
  store.saveBot(next)
  // Recovery and Run handover require any new or replacement Home pointer to be durable on disk first.
  if (
    (bot.remoteOfferKickoff && bot.firstRun) ||
    previousHome !== pointer.sessionId ||
    agentChanged
  ) {
    await persistBotStore(store).catch(async (error: unknown) => {
      store.saveBot(bot)
      if (home?.known) {
        await writeBotHome(deps.filesystem, botHomeFolder(base, deps.botsRoot()), base).catch(
          () => undefined
        )
      }
      await persistBotStore(store).catch(() => undefined)
      throw error
    })
  }
  return { previous: bot, next }
}

export function requireStoredBot(store: BotStore, botId: string, includePending = false): Bot {
  const bots = (includePending && store.getBotsIncludingPending?.()) || store.getBots()
  const bot = bots.find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

/** Stamps pending migration sources when an update changes the bot's agent or retries an unfinished one. */
export function withBotAgentMigration(
  previous: Bot,
  next: Bot,
  agentSpecified: boolean
): { next: Bot; pendingFrom: BotAgent[]; shouldSync: boolean } {
  const pendingFrom = pendingBotAgentMigrations(previous, next.agent)
  const shouldSync = next.agent !== previous.agent || (agentSpecified && pendingFrom.length > 0)
  return {
    next:
      shouldSync && pendingFrom.length > 0
        ? { ...next, migratingAutomationsFrom: pendingFrom }
        : next,
    pendingFrom,
    shouldSync
  }
}

/** Saves `next` durably when automations are about to move, rolling back the store on disk failure. */
export async function saveBotWithDurableMigration(
  store: BotStore,
  previous: Bot,
  next: Bot,
  durable: boolean
): Promise<void> {
  if (next.name !== previous.name) {
    store.updateFolderWorkspace(previous.folderWorkspaceId, { name: next.name })
  }
  store.saveBot(next)
  if (!durable) {
    return
  }
  await persistBotStore(store).catch((error: unknown) => {
    store.saveBot(previous)
    if (next.name !== previous.name) {
      store.updateFolderWorkspace(previous.folderWorkspaceId, { name: previous.name })
    }
    throw error
  })
}

/** Runs `botAgentChanged` and clears `migratingAutomationsFrom` only once every automation moves. */
export async function finishBotAgentMigration(
  store: BotStore,
  saved: Bot,
  pendingFrom: readonly BotAgent[],
  deps: Pick<BotControllerDependencies, 'botAgentChanged' | 'notifyBotsWritten'>
): Promise<{ bot: Bot; result: BotAutomationAgentSyncResult }> {
  const result = (await deps.botAgentChanged?.(saved, pendingFrom)) ?? { moved: 0, failed: 0 }
  if (result.failed === 0 && saved.migratingAutomationsFrom) {
    const { migratingAutomationsFrom: _done, ...settled } = saved
    store.saveBot(settled)
    await persistBotStore(store).catch(() => undefined)
    deps.notifyBotsWritten(false)
    return { bot: settled, result }
  }
  return { bot: saved, result }
}
