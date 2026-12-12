import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import {
  botHome,
  withBotHome,
  withUnrecordedBotHomeAgents,
  type BotHomeOf,
  type BotHomePointer
} from '../../shared/bots/bot-home-of'
import type { BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { readBotHomePicture } from './bot-avatar-revision'
import { type BotHomeFilesystem, botHomeFolder, writeBotHome } from './bot-home'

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

export type BotHomeAgentUpdate = BotAgent | { agent: BotAgent; launch?: BotLaunch | null }

export async function saveBotHomeChange(
  deps: { filesystem: BotHomeFilesystem; botsRoot: () => string },
  store: BotStore,
  botId: string,
  of: BotHomeOf,
  pointer: BotHomePointer,
  agentUpdate?: BotHomeAgentUpdate
): Promise<{ previous: Bot; next: Bot }> {
  const agent = typeof agentUpdate === 'string' ? agentUpdate : agentUpdate?.agent
  const launch = typeof agentUpdate === 'object' ? agentUpdate.launch : undefined
  const bot = requireStoredBot(store, botId)
  const previousHome = botHome(bot, of)
  const agentChanged = of === 'owner' && agent !== undefined && agent !== bot.agent
  const launchChanged = of === 'owner' && launch !== undefined
  const home = agentChanged || launchChanged ? await readBotHomePicture(deps, bot) : null
  const base = home ? home.bot : bot
  let updatedBot = agentChanged
    ? botOnSetup(withUnrecordedBotHomeAgents(base, base.agent), {
        agent,
        ...(launch ? { launch } : {})
      })
    : base
  if (!agentChanged && launchChanged) {
    const { launch: _old, ...rest } = updatedBot
    updatedBot = launch ? { ...rest, launch } : rest
  }
  const now = Date.now()
  const next: Bot = {
    ...updatedBot,
    ...withBotHome(updatedBot, of, pointer, now),
    updatedAt: now
  }
  if (home?.known) {
    await writeBotHome(deps.filesystem, botHomeFolder(next, deps.botsRoot()), next)
  }
  store.saveBot(next)
  // Recovery and Run handover require any new or replacement Home pointer to be durable on disk first.
  if (
    (bot.remoteOfferKickoff && bot.firstRun) ||
    previousHome !== pointer.sessionId ||
    agentChanged ||
    launchChanged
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
