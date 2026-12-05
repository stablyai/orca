import type { Bot } from '../../shared/bot-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import type { FolderWorkspace } from '../../shared/folder-workspaces/folder-workspace-types'
import type { BotHomeFilesystem } from './bot-home'
import type { BotsHomeCreateInput } from './bot-home-workspace'

export type BotEdit = BotHostUpdates | ((bot: Bot) => BotHostUpdates | null)
/** `stillCurrent` runs after the update's home write, just before its save: false saves nothing. */
export type BotUpdateOptions = { stillCurrent?: () => boolean }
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

export function requireStoredBot(store: BotStore, botId: string, includePending = false): Bot {
  const bots = (includePending && store.getBotsIncludingPending?.()) || store.getBots()
  const bot = bots.find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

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
  /** Saved on another agent: its automations that follow it record that agent. */
  botAgentChanged?: (bot: Bot) => void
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
