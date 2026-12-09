import { botLaunchSeedOptions, sameBotLaunchSeed } from '../../shared/bots/bot-launch'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { sharedBotLaunchReconciler } from './bot-launch-reconciler-state'
import type { Bot } from '../../shared/bot-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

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

export function requireStoredBot(store: BotStore, botId: string, includePending = false): Bot {
  const bots = (includePending && store.getBotsIncludingPending?.()) || store.getBots()
  const bot = bots.find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}

export function applySavedBotUpdate(
  bot: Bot,
  updates: BotHostUpdates,
  pictureChoice: boolean
): Bot {
  const updated: Bot = { ...applyBotUpdates(bot, updates), updatedAt: Date.now() }
  if (
    updated.agent !== bot.agent ||
    (updates.launch !== undefined &&
      (!sameBotLaunchSeed(botLaunchSeedOptions(bot.launch), botLaunchSeedOptions(updated.launch)) ||
        sharedBotLaunchReconciler.hasPending(bot.id)))
  ) {
    const revision = (bot.launchRevision ?? 0) + 1
    if (!Number.isSafeInteger(revision)) {
      throw new Error('Bot launch revision exhausted')
    }
    updated.launchRevision = revision
  }
  // Any picture, color or outfit choice counts, even one that sets the same value again. Every other edit
  // keeps the highest revision seen, so rewriting bot.json from a record that lost it can't lower it.
  if (pictureChoice) {
    delete updated.generatedOverMascot
    updated.avatarRevision = (bot.avatarRevision ?? 0) + 1
  }
  return updated
}

export function saveBotUpdate(store: BotStore, previous: Bot, next: Bot): void {
  store.saveBot(next)
  if (next.launchRevision !== undefined && next.launchRevision !== previous.launchRevision) {
    sharedBotLaunchReconciler.abandonRevision(next.id, previous.launchRevision ?? 0)
    sharedBotLaunchReconciler.markPendingWorkspace(next.id, next.launchRevision)
  }
}
