import type { StorePartsPick } from '../../persistence/loading-store/store-parts'
import type { Bot, BotAgent } from '../../../shared/bot-types'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { botOnSetup } from '../../../shared/bots/settings/bot-agent-setup'
import type { BotLaunch } from '../../../shared/bots/chats/bot-launch'
import {
  botHome,
  botHomeAgent,
  botHomes,
  withBotHome,
  withUnrecordedBotHomeAgents,
  type BotHomeOf,
  type BotHomePointer
} from '../../../shared/bots/chats/bot-home-of'
import { applyBotUpdates, type BotHostUpdates } from '../../../shared/rpc-contract/bots-params'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { readBotHomePicture } from '../avatars/bot-avatar-revision'
import { type BotHomeFilesystem, botHomeFolder, writeBotHome } from '../workspaces/bot-home'

export type BotEdit = BotHostUpdates | ((bot: Bot) => BotHostUpdates | null)
export type BotAllocationCheckpoint = (draft: Bot) => Promise<void>
type OfferStorage = Pick<
  RuntimeStore,
  'saveBotOfferDraft' | 'flushPendingOrThrowAsync' | 'getBotsIncludingPending'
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
  OfferStorage &
  Pick<RuntimeStore, 'parts'>

export type BotOfferStore = BotStore &
  Required<OfferStorage> &
  StorePartsPick<{ bots: 'getBotOfferRow' | 'saveBotOfferRow' }>

export function requireBotOfferStore(store: BotStore): asserts store is BotOfferStore {
  if (
    !store.parts?.bots?.getBotOfferRow ||
    !store.parts.bots.saveBotOfferRow ||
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

export function updatedBotRecord(bot: Bot, updates: BotHostUpdates, pictureChoice: boolean): Bot {
  const updated: Bot = { ...applyBotUpdates(bot, updates), updatedAt: Date.now() }
  // Any picture, color or outfit choice counts, even one that sets the same value again. Every other edit
  // keeps the highest revision seen, so rewriting bot.json from a record that lost it can't lower it.
  if (pictureChoice) {
    delete updated.generatedOverMascot
    updated.avatarRevision = (bot.avatarRevision ?? 0) + 1
  }
  return updated
}

/** Persist only the revocation on the old binding. The rest of the edit must not become
 * live until its normal controller notifications and RPC lifecycle can follow. */
export async function persistBotRevocation(
  store: BotStore,
  previous: Bot,
  next: Bot,
  updates: BotHostUpdates,
  notify: (catalogChanged: boolean) => void
): Promise<void> {
  const removing =
    previous.loadProjectAgentsMd !== undefined && next.loadProjectAgentsMd === undefined
  if (updates.loadProjectAgentsMd !== false && !removing) {
    return
  }
  const revoked: Bot = { ...previous, loadProjectAgentsMd: next.loadProjectAgentsMd }
  store.saveBot(revoked)
  try {
    if (!store.flushPendingOrThrowAsync) {
      throw new Error('runtime_unavailable')
    }
    await store.flushPendingOrThrowAsync({
      drainToStableGeneration: false,
      trackedOnly: true,
      profileOnly: true
    })
  } catch (error) {
    // A failed rebind must stay off and a retry must still cross the barrier.
    if (revoked.loadProjectAgentsMd === undefined) {
      store.saveBot({ ...revoked, loadProjectAgentsMd: false })
    }
    throw error
  } finally {
    notify(false)
  }
}

function isBotStore(store: RuntimeStore | null): store is RuntimeStore & BotStore {
  return Boolean(
    store?.getBots &&
    store.saveBot &&
    store.removeBot &&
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
  if (home?.known) {
    await writeBotHome(deps.filesystem, botHomeFolder(next, deps.botsRoot()), next)
  }
  store.saveBot(next)
  // Recovery and Run handover require any new or replacement Home pointer to be durable on disk first.
  if (
    (bot.remoteOfferKickoff && bot.firstRun) ||
    previousHome !== pointer.sessionId ||
    homeAgentChanged ||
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
