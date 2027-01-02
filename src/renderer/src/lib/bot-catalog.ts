// Every listed host's bots, read from its runtime; the catalog-change bridge refreshes the host that changed.
import { useContext, useMemo, useSyncExternalStore } from 'react'
import type { Bot, BotLarkApp } from '../../../shared/bot-types'
import { botHostKey } from '#shared/bots/hosts/bot-host-key'
import { createListenerSet } from '#shared/collections/listener-set'
import type { BotMemoryHistoryView } from '../../../shared/bots/soul-memory/bot-memory-history'
import type { BotListWait } from '../../../shared/bots/automations/bot-list-waits'
import {
  applyBotUpdates,
  type BotCreateParams,
  type BotDeleteParams,
  type BotSessionStartParams,
  type BotTakeOverParams,
  type BotUpdateParams
} from '../../../shared/rpc-contract/bots-params'
import type { BotDeleted, BotDeletePlan } from '#shared/bots/deletion/bot-delete-plan'
import { BOT_DELETE_REPLY_TIMEOUT_MS } from '#shared/bots/deletion/bot-delete-reply-timeout'
import {
  HOSTS_BEFORE,
  isMethodMissing,
  isMethodUnknownToRelay
} from '#shared/older-versions/hosts-before'
import type { BotConnectionChange } from '#shared/rpc-contract/bots-connector-setup-params'
import type { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { callRememberedRuntimeWrite } from '@/runtime/rpc/calls/remembered-runtime-write'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from './bots-enabled'
import {
  publishBots as publish,
  readBots,
  readBotThreadReplies,
  readBotItemsNeedingOwner,
  readBotWaits,
  readBotPairedServerAsk,
  readBotTeamsEvents,
  readBotWebhooks,
  readBotWorkIntros,
  readBotWorkSaves,
  markBotWorkSaves,
  readBotHostConnectorStatus,
  readConnectorNeedsSignIn,
  type BotHostConnectorStatus,
  readBotsListedOrPending,
  readHasBot,
  readHasSyncedBot,
  readBotHostIds,
  readBotRoster,
  readPausedBots,
  readHostBots,
  stampBotHost,
  subscribeToBotChanges
} from './bot-catalog-snapshot'
import { sharedBotHostOf } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { canTakeTask } from './bot-host-views'
import { withKeptBotHomes } from './bots/hosts/bot-host-kept-homes'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import {
  beginBotHostUpdate,
  followBotHostNotices,
  refreshBotHost,
  refreshBots
} from './bot-host-refresh'
import { botHostTarget, callBotRpc, ownBotHost, type BotRef } from './bot-hosts'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'
import { isBotHome, isHome, type BotHomeOwner } from '../../../shared/bots/workspaces/bot-homes'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

export {
  chatOpenedByBot,
  openBotChat,
  openBotHome,
  openBotHomeTab,
  openBotHomeTabById,
  openBotWorkspace
} from './bot-home-open'

export { readBots, readHostBots, refreshBotHost, refreshBots, subscribeToBotChanges }

const NO_BOTS: readonly Bot[] = []

let loaded = false

function subscribe(listener: () => void): () => void {
  const unsubscribe = subscribeToBotChanges(listener)
  if (!loaded) {
    loaded = true
    // For the session: each host's change, or its coming back, re-reads only that host.
    followBotHostNotices()
    void refreshBots()
  }
  return unsubscribe
}
export { subscribe as subscribeToBotCatalog }

const useCatalogRead = <T>(read: () => T): T => useSyncExternalStore(subscribe, read, read)

const readNoBots = (): readonly Bot[] => NO_BOTS

/** Roster readers follow the bots in order and observe host availability and activity separately. */
export function useBots(
  enabled = true,
  updates: 'catalog' | 'roster' = 'catalog',
  select?: (bots: readonly Bot[]) => readonly Bot[]
): readonly Bot[] {
  const source = updates === 'roster' ? readBotRoster : readBots
  const active = select ? () => select(source()) : source
  const read = enabled ? active : readNoBots
  return useSyncExternalStore(enabled ? subscribe : subscribeToNothing, read, read)
}

export const usePausedBots = (): readonly Bot[] => useCatalogRead(readPausedBots)

const readHasAnyBot = (): boolean => readBots().length > 0
const readFalse = (): boolean => false

/** Starts the listing, like useBots, and follows whether it contains any bots. */
export function useBotPresence(): boolean {
  return useCatalogRead(readHasAnyBot)
}

const readHasReachableBot = (): boolean => readBots().some(canTakeTask)

/** Starts the listing, and follows whether any bot can take a task now; reads nothing while disabled. */
export function useHasReachableBot(enabled: boolean): boolean {
  const read = enabled ? readHasReachableBot : readFalse
  return useSyncExternalStore(enabled ? subscribe : subscribeToNothing, read, read)
}

/** Whether any listed bot is synced to Slack, GitHub or Discord. Passive: follows bots another
 *  surface listed and starts no listing itself; reads nothing while disabled. */
export function useHasSyncedConnectorBot(enabled: boolean): boolean {
  const read = enabled ? readHasSyncedBot : readFalse
  return useSyncExternalStore(enabled ? subscribeToBotChanges : subscribeToNothing, read, read)
}

/** Whether any bot is listed. Passive: starts no listing itself; reads nothing while disabled. */
export function useHasListedBot(enabled: boolean): boolean {
  const read = enabled ? readHasAnyBot : readFalse
  return useSyncExternalStore(enabled ? subscribeToBotChanges : subscribeToNothing, read, read)
}

/** `readBotsListedOrPending`, kept current. Passive: starts no listing itself. */
export function useBotsListedOrPending(): boolean {
  return useSyncExternalStore(
    subscribeToBotChanges,
    readBotsListedOrPending,
    readBotsListedOrPending
  )
}

/** The bots' and groups' homes: the store's, and each away server's kept homes. Other folder
 * workspaces' writes (activity, unread) keep this identity. */
export function useBotHomeWorkspaces(
  bots: readonly Bot[],
  groups: readonly BotHomeOwner[]
): readonly FolderWorkspace[] {
  const selectHomes = useMemo(() => createBotHomesSelector([...bots, ...groups]), [bots, groups])
  const homes = useAppStoreKey('folderWorkspaces', useShallow(selectHomes))
  // The listed hosts change when a server is first listed from its kept read.
  const hostIds = useSyncExternalStore(subscribe, readBotHostIds, readBotHostIds)
  return useMemo(() => withKeptBotHomes(homes, hostIds, bots), [homes, hostIds, bots])
}

const NO_FOLDERS: readonly FolderWorkspace[] = []

/** The owners' homes among the store's folder workspaces, filtered again only when that list changes. */
function createBotHomesSelector(
  owners: readonly BotHomeOwner[]
): (folders: readonly FolderWorkspace[]) => readonly FolderWorkspace[] {
  if (!owners.length) {
    return () => NO_FOLDERS
  }
  const only = owners.length === 1 ? owners[0] : undefined
  const selected = new WeakMap<readonly FolderWorkspace[], FolderWorkspace[]>()
  let indexed: ((folder: FolderWorkspace) => boolean) | undefined
  return (folders) => {
    if (!folders?.length) {
      return NO_FOLDERS
    }
    const previous = selected.get(folders)
    if (previous) {
      return previous
    }
    // Short lists are cheaper to scan directly.
    if (owners.length >= 2 && folders.length >= 16) {
      indexed ??= homeFilter(owners)
    }
    const homes: FolderWorkspace[] = []
    for (const folder of folders) {
      const matches = only
        ? isBotHome(folder, only)
        : indexed
          ? indexed(folder)
          : isHome(folder, owners)
      if (matches) {
        homes.push(folder)
      }
    }
    selected.set(folders, homes)
    return homes
  }
}

function homeFilter(owners: readonly BotHomeOwner[]): (folder: FolderWorkspace) => boolean {
  const hosts = new Map<string, Set<ExecutionHostId>>()
  for (const owner of owners) {
    const { folderWorkspaceId: id, hostId } = owner
    const known = hosts.get(id)
    if (known) {
      known.add(hostId)
    } else {
      hosts.set(id, new Set([hostId]))
    }
  }
  return (folder) => hosts.get(folder.id)?.has(getRepoExecutionHostId(folder)) ?? false
}

/** One host's bots, for what belongs to that computer, such as its own accounts in Settings › Bots;
 *  `enabled: false` reads nothing and starts no listing. */
export function useHostBots(hostId: ExecutionHostId, enabled = true): readonly Bot[] {
  const read = enabled ? (): readonly Bot[] => readHostBots(hostId) : readNoBots
  return useSyncExternalStore(enabled ? subscribe : subscribeToNothing, read, read)
}

const readNoBot = (): null => null

/**
 * The bot a chat card names by id alone: `bot` once listed (null before, or for none), and `ref`
 * to call its host. Ids are random per host, so it is the bot on the computer the chat runs on,
 * or this app's own outside a chat.
 */
export function useCardBot(botId: string): { bot: Bot | null; ref: BotRef } {
  const target = useContext(NativeChatVisualOwnerContext)?.target
  const hostId = target ? getRuntimeTargetHostId(target) : ownBotHost().hostId
  const bot = useBots().find((entry) => entry.id === botId && entry.hostId === hostId) ?? null
  const ref = useMemo(() => ({ hostId, id: botId }), [hostId, botId])
  return { bot, ref }
}

/** `readHasBot`, or null while `enabled` is false. */
export function useHasBot(enabled: boolean): boolean | null {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeToNothing,
    enabled ? readHasBot : readNoBot,
    enabled ? readHasBot : readNoBot
  )
}

/** The bot's waits still waiting, from the last list read; none from an older host. */
export function useBotWaits(bot: BotRef): readonly BotListWait[] {
  return useCatalogRead((): readonly BotListWait[] => readBotWaits(bot))
}

/** Whether the agent shows a paired server's prompt, from its host's last list read. */
export function useBotPairedServerAsk(bot: BotRef): boolean {
  return useCatalogRead((): boolean => readBotPairedServerAsk(bot))
}

/** The bot's Needs you items that aren't stale, from its host's last list read or items notice; null
 *  until one lands, or with no bot. */
export function useListedBotItemsNeedingOwner(bot: BotRef | null): number | null {
  return useCatalogRead((): number | null => (bot ? readBotItemsNeedingOwner(bot) : null))
}

/** Whether results can go to an event's thread: the host's Orca Cloud binds it; false for no host. */
export function useBotThreadReplies(hostId: ExecutionHostId | null): boolean {
  return useCatalogRead((): boolean => (hostId ? readBotThreadReplies(hostId) : false))
}

/** Whether the host's Orca Cloud takes webhooks; undefined from an older host, which doesn't say, or for no host. */
export function useBotWebhooks(hostId: ExecutionHostId | null): boolean | undefined {
  return useCatalogRead((): boolean | undefined => (hostId ? readBotWebhooks(hostId) : undefined))
}

/** Whether the host's Orca Cloud sends events of Teams; undefined while that isn't known, or for no host. */
export function useBotTeamsEvents(hostId: ExecutionHostId | null): boolean | undefined {
  return useCatalogRead((): boolean | undefined =>
    hostId ? readBotTeamsEvents(hostId) : undefined
  )
}

/** Whether the host must sign in to Orca again before its bots hear anything; re-read on its bots change. */
export function useConnectorNeedsSignIn(hostId: ExecutionHostId): boolean {
  return useCatalogRead((): boolean => readConnectorNeedsSignIn(hostId))
}

/** Without loading the list, which the sidebar keeps loaded while bots are on. */
export const useBotWorkIntros = (): ReturnType<typeof readBotWorkIntros> =>
  useSyncExternalStore(subscribeToBotChanges, readBotWorkIntros)

/** The work choices being saved, in every view of the bot. */
export const useBotWorkSaves = (): ReturnType<typeof readBotWorkSaves> =>
  useSyncExternalStore(subscribeToBotChanges, readBotWorkSaves)

/** The host's link to Orca Cloud, from its last bots.list; undefined from an older host or without Orca Cloud. */
export function useBotHostConnectorStatus(
  hostId: ExecutionHostId
): BotHostConnectorStatus | undefined {
  return useCatalogRead((): BotHostConnectorStatus | undefined =>
    readBotHostConnectorStatus(hostId)
  )
}

/** Settings › Bots › Enable bots, on unless turned off. Off hides every bot surface; the bots and their folders stay. */
export function useBotsEnabled(): boolean {
  return useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
}

/** `useBotsEnabled` for code outside React. */
export function readBotsEnabled(): boolean {
  return selectBotsEnabled(useAppStore.getState())
}

type BotRpcOptions = Parameters<typeof callRuntimeRpc>[3]

type PendingTopicMentionSave = {
  confirmed: boolean
  inFlight: number
}

const topicMentionSaveListeners = createListenerSet()
// Track host-confirmed requireMentionInGroupTopics across concurrent or remounted saves so
// offline failures always restore the last value confirmed by the host.
const pendingTopicMentionSaves = new Map<string, PendingTopicMentionSave>()

const larkTopicMentionSaveKey = (bot: BotRef, appId: string): string =>
  `${botHostKey(bot.hostId, bot.id)} ${appId}`

function withLarkAppTopicMention(
  apps: readonly BotLarkApp[],
  appId: string,
  requireMentionInGroupTopics: boolean
): BotLarkApp[] {
  return apps.map((app) => {
    if (app.appId !== appId) {
      return app
    }
    const { requireMentionInGroupTopics: _discard, ...base } = app
    return requireMentionInGroupTopics ? { ...base, requireMentionInGroupTopics: true } : base
  })
}

function publishTopicMentionValue(
  hostId: ExecutionHostId,
  botId: string,
  appId: string,
  requireMentionInGroupTopics: boolean
): void {
  publish(
    readHostBots(hostId).map((entry) =>
      entry.id === botId && entry.larkApps
        ? {
            ...entry,
            larkApps: withLarkAppTopicMention(entry.larkApps, appId, requireMentionInGroupTopics)
          }
        : entry
    ),
    undefined,
    hostId
  )
}

/** Whether a `larkTopicMention` save is currently in flight for `bot`/`appId`. */
export function isLarkTopicMentionSaving(bot: BotRef, appId: string): boolean {
  return pendingTopicMentionSaves.has(larkTopicMentionSaveKey(bot, appId))
}

/** Shared pending state for a `larkTopicMention` save across mounted/remounted toggle instances. */
export function useLarkTopicMentionSaving(bot: BotRef, appId: string): boolean {
  const key = larkTopicMentionSaveKey(bot, appId)
  const read = (): boolean => pendingTopicMentionSaves.has(key)
  return useSyncExternalStore(topicMentionSaveListeners.subscribe, read, read)
}

/** Makes the bot on `hostId`; it answers stamped with the host that lists it, so calls about it go there. */
export async function createBot(
  hostId: ExecutionHostId,
  params: BotCreateParams,
  options?: BotRpcOptions
): Promise<Bot> {
  const { bot } = await callRememberedRuntimeWrite(
    botHostTarget(hostId),
    'bots.create',
    params,
    options
  )
  // Why: "this computer" in Orca Web is its one server, and that server lists the bot.
  const serverId =
    hostId === LOCAL_EXECUTION_HOST_ID
      ? getPairedWebClientEnvironmentId(useAppStore.getState())
      : null
  const listedHostId = serverId ? toRuntimeExecutionHostId(serverId) : hostId
  // The host's answer lists the bot: a list read sent before it, or one that fails, can't drop it.
  const endUpdate = beginBotHostUpdate(listedHostId)
  const listed = readHostBots(listedHostId)
  if (!listed.some((entry) => entry.id === bot.id)) {
    publish([...listed, bot], undefined, listedHostId)
  }
  await endUpdate()
  return stampBotHost(listedHostId, bot)
}

/** Shown at once, so a second change made before the first lands builds on it. */
export async function updateBot(target: BotRef, updates: BotUpdateParams['updates']): Promise<Bot> {
  const { hostId } = target
  const before = readHostBots(hostId).find((entry) => entry.id === target.id)
  const topicMention = updates.larkTopicMention
  const topicMentionKey = topicMention ? larkTopicMentionSaveKey(target, topicMention.appId) : null
  let topicMentionState: PendingTopicMentionSave | undefined
  if (topicMention && topicMentionKey) {
    const existing = pendingTopicMentionSaves.get(topicMentionKey)
    if (existing) {
      topicMentionState = existing
      topicMentionState.inFlight += 1
    } else {
      const confirmed =
        before?.larkApps?.find((saved) => saved.appId === topicMention.appId)
          ?.requireMentionInGroupTopics === true
      topicMentionState = { confirmed, inFlight: 1 }
      pendingTopicMentionSaves.set(topicMentionKey, topicMentionState)
      topicMentionSaveListeners.notify()
    }
  }
  let settledTopicMention = false
  const finishTopicMention = (confirmed?: boolean): boolean | undefined => {
    if (!topicMentionKey || !topicMentionState || settledTopicMention) {
      return undefined
    }
    settledTopicMention = true
    if (confirmed !== undefined) {
      topicMentionState.confirmed = confirmed
    }
    topicMentionState.inFlight -= 1
    if (topicMentionState.inFlight > 0) {
      return undefined
    }
    pendingTopicMentionSaves.delete(topicMentionKey)
    topicMentionSaveListeners.notify()
    return topicMentionState.confirmed
  }
  publish(
    readHostBots(hostId).map((entry) =>
      entry.id === target.id ? applyBotUpdates(entry, updates) : entry
    ),
    undefined,
    hostId
  )
  markBotWorkSaves(target, updates, true)
  const endUpdate = beginBotHostUpdate(hostId)
  try {
    const { bot } = await callBotRpc(target, 'bots.update', {
      botId: target.id,
      updates
    })
    const confirmedTopicMention = finishTopicMention(
      topicMention
        ? bot.larkApps?.find((app) => app.appId === topicMention.appId)
            ?.requireMentionInGroupTopics === true
        : undefined
    )
    if (topicMention && confirmedTopicMention !== undefined) {
      publishTopicMentionValue(hostId, target.id, topicMention.appId, confirmedTopicMention)
    }
    return stampBotHost(hostId, bot)
  } catch (error) {
    const restoredTopicMention = finishTopicMention()
    // The list isn't read again while its computer is away, so the refused answer would stay shown.
    const refused = {
      ...(updates.codeWork !== undefined && { codeWork: before?.codeWork }),
      ...(updates.questions !== undefined && { questions: before?.questions }),
      ...(updates.paused !== undefined && before && { paused: before.paused })
    }
    publish(
      readHostBots(hostId).map((entry) => {
        if (entry.id !== target.id) {
          return entry
        }
        const restoredApps =
          topicMention && restoredTopicMention !== undefined && entry.larkApps
            ? withLarkAppTopicMention(entry.larkApps, topicMention.appId, restoredTopicMention)
            : undefined
        return { ...entry, ...refused, ...(restoredApps ? { larkApps: restoredApps } : {}) }
      }),
      undefined,
      hostId
    )
    throw error
  } finally {
    finishTopicMention()
    markBotWorkSaves(target, updates, false)
    await endUpdate()
  }
}

/** A teammate's change to one place the shared bot is in; the host applies it to the list it has now. */
export async function setBotConnection(bot: BotRef, change: BotConnectionChange): Promise<void> {
  const endUpdate = beginBotHostUpdate(bot.hostId)
  try {
    await callBotRpc(bot, 'bots.connection.set', { botId: bot.id, ...change })
  } finally {
    await endUpdate()
  }
}

/** Takes every line stating the words of the fact on `line` out of the bot's MEMORY.md on its
 *  host, so no turn end puts them back. */
export async function forgetBotMemory(bot: BotRef, line: string): Promise<void> {
  await callBotRpc(bot, 'bots.memory.forget', { botId: bot.id, fact: line })
}

/** A new fact in the bot's MEMORY.md, or `fact` (its words as shown) reworded. */
export function editBotMemory(
  bot: BotRef,
  text: string,
  fact?: string
): Promise<{ alreadyInMemory?: boolean }> {
  return callBotRpc(bot, 'bots.memory.edit', { botId: bot.id, text, ...(fact ? { fact } : {}) })
}

/** The changes to the bot's MEMORY.md, newest first. */
export async function readBotMemoryHistory(bot: BotRef): Promise<BotMemoryHistoryView[]> {
  const { rows } = await callBotRpc(bot, 'bots.memory.history', {
    botId: bot.id
  })
  // What the owner did reads "You" only to them.
  const owner = sharedBotHostOf(bot.hostId)?.ownerName
  return owner === undefined
    ? rows
    : rows.map((row) =>
        row.by.kind === 'owner' && !row.by.via
          ? { ...row, by: { ...row.by, name: row.by.name ?? owner } }
          : row
      )
}

/** The approved requests that changed its SOUL.md, newest first. */
export const readBotSoulHistory = (bot: BotRef): Promise<BotMemoryHistoryView[]> =>
  callBotRpc(bot, 'bots.wishes.soulHistory', { botId: bot.id }).then(({ rows }) => rows)

/** Undoes one change; false when the file no longer had anything of it to undo. */
export const undoBotMemoryChange = (bot: BotRef, id: string): Promise<boolean> =>
  callBotRpc(bot, 'bots.memory.undo', { botId: bot.id, id }).then(({ undone }) => undone)

/** A new conversation with the bot beside its Chat, on its agent or `agent`, with its preamble. */
export const startBotSession = (
  bot: BotRef,
  params: Omit<BotSessionStartParams, 'botId'>
): Promise<string> =>
  callBotRpc(bot, 'bots.session.start', { ...params, botId: bot.id }).then(
    ({ sessionId }) => sessionId
  )

/** Tells the bot of a workspace the owner handed it, already under its home; the chat it was told in. */
export const takeOverWorkspace = (
  bot: BotRef,
  params: Omit<BotTakeOverParams, 'botId'>
): Promise<string> =>
  callBotRpc(bot, 'bots.takeOver', { ...params, botId: bot.id }).then(({ sessionId }) => sessionId)

export { readBotAvatarPng, readBotAvatarUpload, uploadBotAvatar } from './bot-avatar-rpc'

export const deleteBot = async (
  bot: BotRef,
  params: Omit<BotDeleteParams, 'botId'> = {}
): Promise<BotDeleted> => {
  const deleted = await callBotRpc(
    bot,
    'bots.delete',
    { ...params, botId: bot.id },
    { responseTimeoutMs: BOT_DELETE_REPLY_TIMEOUT_MS }
  )
  await refreshBotHost(bot.hostId)
  return deleted
}

/** What a whole delete will do; null on a host that only knows how to keep the folder and chats. */
export const readBotDeletePlan = (bot: BotRef): Promise<BotDeletePlan | null> =>
  callBotRpc(bot, 'bots.deletePlan', { botId: bot.id }).catch((error: unknown) => {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_330) || isMethodUnknownToRelay(error)) {
      return null
    }
    throw error
  })
