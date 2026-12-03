import type { Bot } from '../../shared/bot-types'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

export type BotEdit = BotHostUpdates | ((bot: Bot) => BotHostUpdates | null)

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
  Pick<
    RuntimeStore,
    | 'flushPendingOrThrowAsync'
    | 'getBotOfferJournal'
    | 'saveBotOfferJournal'
    | 'getBotsIncludingPending'
  >

export type BotOfferStore = BotStore &
  Required<
    Pick<
      RuntimeStore,
      | 'getBotOfferJournal'
      | 'saveBotOfferJournal'
      | 'flushPendingOrThrowAsync'
      | 'getBotsIncludingPending'
    >
  >

export function requireBotOfferStore(store: BotStore): BotOfferStore {
  if (
    !store.getBotOfferJournal ||
    !store.saveBotOfferJournal ||
    !store.flushPendingOrThrowAsync ||
    !store.getBotsIncludingPending
  ) {
    throw new Error('runtime_unavailable')
  }
  return store as BotOfferStore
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
  if (bot.remoteOfferStage === 'created' && bot.firstRun) {
    await persistBotStore(store)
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
