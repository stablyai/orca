import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import {
  botHome,
  botHomes,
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
  { followedMode, ...pointer }: BotHomeSave,
  agent?: BotAgent
): Promise<{ previous: Bot; next: Bot }> {
  const bot = requireStoredBot(store, botId)
  const previousHome = botHome(bot, of)
  const agentChanged = of === 'owner' && agent !== undefined && agent !== bot.agent
  const home = agentChanged ? await readBotHomePicture(deps, bot) : null
  const base = home ? home.bot : bot
  const updatedBot = agentChanged
    ? botOnSetup(withUnrecordedBotHomeAgents(base, base.agent), { agent })
    : base
  const placed = { ...updatedBot, ...withBotHome(updatedBot, of, pointer) }
  const next: Bot = {
    ...placed,
    homePermissionFollowed: homesFollowed(
      placed,
      placed.permissionMode || previousHome === pointer.sessionId
        ? undefined
        : { entries: { [pointer.sessionId]: followedMode ?? null } }
    ),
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

type BotHomeFollowEntry = NonNullable<Bot['homePermissionFollowed']>[string]

/** A Home pointer to save, with the entry a Default bot's new Home starts with. */
export type BotHomeSave = BotHomePointer & { followedMode?: BotHomeFollowEntry }

/** Per-Home entry changes (null removes one); `replace` starts from none. */
export type BotHomeFollowChanges = {
  replace?: true
  entries: Record<string, BotHomeFollowEntry | null>
}

/** The bot's per-Home follow entries after `changes`, kept to its current Homes. */
export function homesFollowed(
  bot: Bot,
  changes?: BotHomeFollowChanges
): Bot['homePermissionFollowed'] {
  const entries = changes?.replace ? {} : { ...bot.homePermissionFollowed }
  for (const [sessionId, entry] of Object.entries(changes?.entries ?? {})) {
    // Only a reset to Default undoes a pick; a pass's change comes from an older read.
    if (!changes?.replace && entries[sessionId] === 'picked') {
      continue
    }
    if (entry) {
      entries[sessionId] = entry
    } else {
      delete entries[sessionId]
    }
  }
  const homes = new Set(botHomes(bot).map((home) => home.sessionId))
  const kept = Object.entries(entries).filter(([sessionId]) => homes.has(sessionId))
  return kept.length > 0 ? Object.fromEntries(kept) : undefined
}

/** Applies follow-entry changes to the stored bot, under the controller's write order. */
export function saveHomePermissionFollowed(
  deps: {
    getStore: () => RuntimeStore | null
    notifyBotsWritten: (catalogChanged: boolean) => void
  },
  botId: string,
  changes: BotHomeFollowChanges
): void {
  const store = requireBotStore(deps.getStore())
  const bot = store.getBots().find((entry) => entry.id === botId)
  if (!bot) {
    return
  }
  const next = homesFollowed(bot, changes)
  if (JSON.stringify(next) !== JSON.stringify(bot.homePermissionFollowed)) {
    store.saveBot({ ...bot, homePermissionFollowed: next, updatedAt: Date.now() })
    deps.notifyBotsWritten(false)
  }
}

export function requireStoredBot(store: BotStore, botId: string, includePending = false): Bot {
  const bots = (includePending && store.getBotsIncludingPending?.()) || store.getBots()
  const bot = bots.find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  return bot
}
