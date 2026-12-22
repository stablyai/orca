import type { Bot, BotAgent } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import type { BotLaunch } from '../../shared/bots/bot-launch'
import {
  botHome,
  botHomeAgent,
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
  Pick<RuntimeStore, 'prepareBotUpdate'> &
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
  await store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false, trackedOnly: true })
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

/** Both Home and Settings can change an existing agent launch. Guard the home file too. */
export async function saveBotUpdate(
  store: BotStore,
  previous: Bot,
  next: Bot,
  writeHome: (value: Bot) => Promise<void>,
  durable = false
): Promise<void> {
  // A refused registration change must leave Home untouched, even on a read-only disk.
  const preparing = store.prepareBotUpdate?.(previous, next)
  const release = preparing && (await preparing)
  let renamed = false
  let saved = false
  let committed = true
  try {
    await writeHome(next)
    if (next.name !== previous.name) {
      store.updateFolderWorkspace(previous.folderWorkspaceId, { name: next.name })
      renamed = true
    }
    store.saveBot(next)
    saved = true
    if (release || durable) {
      committed = false
      await persistBotStore(store)
      committed = true
    }
  } catch (error) {
    // Home writes are idempotent. Retry a transient failure before rolling the profile back.
    // A second failure must surface before any older profile replaces a saved edit.
    await writeHome(previous).catch(() => writeHome(previous))
    if (renamed) {
      store.updateFolderWorkspace(previous.folderWorkspaceId, { name: previous.name })
    }
    if (saved) {
      store.saveBot(previous)
      try {
        await persistBotStore(store)
        committed = true
      } catch {
        // Keep hooks protected until the next successful profile write.
      }
    }
    throw error
  } finally {
    // The connector retries failed transfers. A later refresh must not suppress the
    // saved-bot notification or replace the original error when the save failed.
    try {
      await release?.(committed)
    } catch {
      console.warn('[bots] could not refresh registrations after a bot update')
    }
  }
}

export async function saveBotHomeChange(
  deps: { filesystem: BotHomeFilesystem; botsRoot: () => string },
  store: BotStore,
  botId: string,
  of: BotHomeOf,
  { followedMode, onlyIfSameHomeRoot, ...pointer }: BotHomeSave,
  agentUpdate?: BotHomeAgentUpdate
): Promise<{ previous: Bot; next: Bot }> {
  const agent = typeof agentUpdate === 'string' ? agentUpdate : agentUpdate?.agent
  const launch = typeof agentUpdate === 'object' ? agentUpdate.launch : undefined
  const bot = requireStoredBot(store, botId)
  const previousHome = botHome(bot, of)
  const previousHomeAgent = botHomeAgent(bot, of)
  const homeAgentChanged = previousHomeAgent !== undefined && previousHomeAgent !== pointer.agent
  if (
    onlyIfSameHomeRoot &&
    (!previousHome || onlyIfSameHomeRoot(previousHome) !== onlyIfSameHomeRoot(pointer.sessionId))
  ) {
    return { previous: bot, next: bot }
  }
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
  const placed = { ...updatedBot, ...withBotHome(updatedBot, of, pointer, now) }
  const next: Bot = {
    ...placed,
    homePermissionFollowed: homesFollowed(
      placed,
      placed.permissionMode || previousHome === pointer.sessionId
        ? undefined
        : { entries: { [pointer.sessionId]: followedMode ?? null } }
    ),
    updatedAt: now
  }
  // Recovery and Run handover require any new or replacement Home pointer to be durable on disk first.
  const durable = Boolean(
    (bot.remoteOfferKickoff && bot.firstRun) ||
    previousHome !== pointer.sessionId ||
    homeAgentChanged ||
    agentChanged ||
    launchChanged
  )
  await saveBotUpdate(
    store,
    bot,
    next,
    async (value) => {
      if (home?.known) {
        const record = value === bot ? base : value
        await writeBotHome(deps.filesystem, botHomeFolder(record, deps.botsRoot()), record)
      }
    },
    durable
  )
  return { previous: bot, next }
}

type BotHomeFollowEntry = NonNullable<Bot['homePermissionFollowed']>[string]

/** A Home pointer to save, with the entry a Default bot's new Home starts with. */
export type BotHomeSave = BotHomePointer & {
  followedMode?: BotHomeFollowEntry
  onlyIfSameHomeRoot?: (sessionId: string) => string
}

/** Per-Home/group entry changes (null removes one); `replace` starts from none. */
export type BotHomeFollowChanges = {
  replace?: true
  entries: Record<string, BotHomeFollowEntry | null>
  /** When supplied by a full sync pass, stale removed group member session entries are pruned. */
  activeGroupSessionIds?: readonly string[]
}

/** The bot's per-Home (and active group member) follow entries after `changes`. */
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
  const activeGroups = changes?.activeGroupSessionIds
    ? new Set(changes.activeGroupSessionIds)
    : null
  const kept = Object.entries(entries).filter(
    ([sessionId]) =>
      homes.has(sessionId) ||
      (isBotGroupMemberSession(sessionId) && (!activeGroups || activeGroups.has(sessionId)))
  )
  return kept.length > 0 ? Object.fromEntries(kept) : undefined
}

/** Applies each bot's follow-entry changes in one save, under the controller's write order. */
export function saveHomePermissionFollowed(
  deps: {
    getStore: () => RuntimeStore | null
    notifyBotsWritten: (catalogChanged: boolean) => void
  },
  changesByBot: ReadonlyMap<string, BotHomeFollowChanges>
): void {
  const store = requireBotStore(deps.getStore())
  const pending = new Map(changesByBot)
  const changed: Bot[] = []
  const now = Date.now()
  for (const bot of store.getBots()) {
    const changes = pending.get(bot.id)
    if (!changes) {
      continue
    }
    pending.delete(bot.id)
    const next = homesFollowed(bot, changes)
    if (JSON.stringify(next) !== JSON.stringify(bot.homePermissionFollowed)) {
      changed.push({ ...bot, homePermissionFollowed: next, updatedAt: now })
    }
  }
  if (changed.length > 0) {
    store.saveBot(...changed)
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

export function findBotDeleteWorkspace(
  store: BotStore,
  bot: Bot,
  folderPath: string,
  includePending: boolean
) {
  const workspaces = store.getFolderWorkspaces()
  return (
    workspaces.find((entry) => entry.id === bot.folderWorkspaceId) ??
    (includePending && bot.folderWorkspaceId === bot.id
      ? workspaces.find((entry) => !entry.connectionId && entry.folderPath === folderPath)
      : undefined)
  )
}
