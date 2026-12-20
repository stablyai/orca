import { join } from 'node:path'
import type { Bot, BotAgent } from '../../shared/bot-types'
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
import { assertBotOwnsHome, type BotHomeFilesystem, botHomeFolder, writeBotHome } from './bot-home'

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

export async function saveBotHomeChange(
  deps: { filesystem: BotHomeFilesystem; botsRoot: () => string },
  store: BotStore,
  botId: string,
  of: BotHomeOf,
  {
    followedMode,
    onlyIfSameHomeRoot,
    expectedSetup,
    switchCommit,
    switchSignal,
    ...pointer
  }: BotHomeSave,
  agentUpdate?: BotHomeAgentUpdate
): Promise<{ previous: Bot; next: Bot }> {
  const agent = typeof agentUpdate === 'string' ? agentUpdate : agentUpdate?.agent
  const launch = typeof agentUpdate === 'object' ? agentUpdate.launch : undefined
  const bot = requireStoredBot(store, botId)
  if (
    switchSignal?.aborted ||
    (switchCommit && bot.paused) ||
    (expectedSetup &&
      (expectedSetup.agent !== bot.agent ||
        JSON.stringify(expectedSetup.launch) !== JSON.stringify(bot.launch)))
  ) {
    throw new StaleBotSetupError()
  }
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
  const home =
    agentChanged || launchChanged || switchCommit ? await readBotHomePicture(deps, bot) : null
  if (switchCommit && !home?.known) {
    const manifest = join(botHomeFolder(bot, deps.botsRoot()), 'bot.json')
    if (!(await deps.filesystem.fileMissing(manifest))) {
      throw new Error('bot_home_unverified')
    }
  }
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
  switchSignal?.throwIfAborted()
  const next: Bot = {
    ...placed,
    ...(switchCommit ? { providerSwitchCommit: switchCommit } : {}),
    homePermissionFollowed: homesFollowed(
      placed,
      placed.permissionMode || previousHome === pointer.sessionId
        ? undefined
        : { entries: { [pointer.sessionId]: followedMode ?? null } }
    ),
    updatedAt: now
  }
  const writeHome = (value: Bot) =>
    writeBotHome(
      deps.filesystem,
      botHomeFolder(value, deps.botsRoot()),
      value,
      undefined,
      !!switchCommit
    )
  let savingStore = false
  try {
    if (home?.known) {
      await writeHome(next)
    }
    savingStore = true
    store.saveBot(next)
    if (
      switchCommit ||
      (bot.remoteOfferKickoff && bot.firstRun) ||
      previousHome !== pointer.sessionId ||
      homeAgentChanged ||
      agentChanged ||
      launchChanged
    ) {
      await persistBotStore(store)
    }
  } catch (error) {
    if (!savingStore && !switchCommit) {
      throw error
    }
    const failures: unknown[] = [error]
    if (home?.known) {
      await writeHome(base).catch((failure: unknown) => failures.push(failure))
    }
    if (savingStore) {
      try {
        store.saveBot(bot)
        await persistBotStore(store)
      } catch (rollback) {
        failures.push(rollback)
      }
    }
    if (switchCommit && failures.length > 1) {
      throw new UncertainBotSwitchError(failures, 'Cannot confirm bot switch rollback')
    }
    throw error
  }
  return { previous: bot, next }
}

type BotHomeFollowEntry = NonNullable<Bot['homePermissionFollowed']>[string]

export class UncertainBotSwitchError extends AggregateError {}
export class StaleBotSetupError extends Error {}

/** A Home pointer to save, with the entry a Default bot's new Home starts with. */
export type BotHomeSave = BotHomePointer & {
  followedMode?: BotHomeFollowEntry
  switchCommit?: string
  switchSignal?: AbortSignal
  expectedSetup?: Pick<Bot, 'agent' | 'launch'>
  onlyIfSameHomeRoot?: (sessionId: string) => string
}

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

export async function checkedDeleteHome(
  deps: {
    getStore: () => RuntimeStore | null
    botsRoot: () => string
    filesystem: BotHomeFilesystem
  },
  botId: string,
  includePending: boolean,
  deleteFolder = false
) {
  const store = requireBotStore(deps.getStore())
  const bot = requireStoredBot(store, botId, includePending)
  const folderPath = botHomeFolder(bot, deps.botsRoot())
  if (deleteFolder) {
    await assertBotOwnsHome(deps.filesystem, folderPath, botId)
  }
  return { store, bot, folderPath }
}
