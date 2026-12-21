// Every listed host's bots, read from its runtime; the catalog-change bridge refreshes the host that changed.
import { useContext, useMemo, useSyncExternalStore } from 'react'
import type { Bot } from '../../../shared/bot-types'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { BotMemoryHistoryView } from '../../../shared/bots/bot-memory-history'
import type { BotListWait } from '../../../shared/bots/bot-list-waits'
import {
  applyBotUpdates,
  type BotCreateParams,
  type BotDeleteParams,
  type BotSessionStartParams,
  type BotTakeOverParams,
  type BotUpdateParams
} from '../../../shared/rpc-contract/bots-params'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { selectBotsEnabled } from './bots-enabled'
import {
  publishBots as publish,
  readBots,
  readBotThreadReplies,
  readBotItemsNeedingOwner,
  readBotWaits,
  readBotPairedServerAsk,
  readBotWebhooks,
  readBotHostConnectorStatus,
  readConnectorNeedsSignIn,
  type BotHostConnectorStatus,
  readHasBot,
  readHasSyncedBot,
  readBotHostIds,
  readHostBots,
  stampBotHost,
  subscribeToBotChanges
} from './bot-catalog-snapshot'
import { withKeptBotHomes } from './bot-host-kept-homes'
import type { FolderWorkspace } from '../../../shared/folder-workspaces/folder-workspace-types'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  beginBotHostUpdate,
  followBotHostNotices,
  refreshBotHost,
  refreshBots
} from './bot-host-refresh'
import { botHostTarget, botRefKey, callBotRpc, ownBotHost, type BotRef } from './bot-hosts'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { NativeChatVisualOwnerContext } from '@/components/native-chat/media/visuals/native-chat-visual-owner'
import { isHome, type BotHomeOwner } from '../../../shared/bots/bot-homes'

export {
  openBotChat,
  openBotHome,
  openBotHomeTab,
  openBotHomeTabById,
  openBotWorkspace
} from './bot-home-open'

export { isHome, readBots, readHostBots, refreshBotHost, refreshBots, subscribeToBotChanges }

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

const subscribeToNothing = (): (() => void) => () => {}
const readNoBots = (): readonly Bot[] => NO_BOTS

/** Every listed host's bots; `enabled: false` reads nothing, for shared surfaces that only need bots on a bot's page. */
export function useBots(enabled = true): readonly Bot[] {
  const read = enabled ? readBots : readNoBots
  return useSyncExternalStore(enabled ? subscribe : subscribeToNothing, read, read)
}

const readHasAnyBot = (): boolean => readBots().length > 0
const readFalse = (): boolean => false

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

/** The bots' and groups' homes: the store's, and each away server's kept homes. Other folder
 * workspaces' writes (activity, unread) keep this identity. */
export function useBotHomeWorkspaces(
  bots: readonly Bot[],
  groups: readonly BotHomeOwner[]
): readonly FolderWorkspace[] {
  const selectHomes = useMemo(() => createBotHomesSelector([...bots, ...groups]), [bots, groups])
  const homes = useAppStore(useShallow(selectHomes))
  // The listed hosts change when a server is first listed from its kept read.
  const hostIds = useSyncExternalStore(subscribe, readBotHostIds, readBotHostIds)
  return useMemo(() => withKeptBotHomes(homes, hostIds, bots), [homes, hostIds, bots])
}

const NO_FOLDERS: readonly FolderWorkspace[] = []

/** The owners' homes among the store's folder workspaces, filtered again only when that list changes. */
function createBotHomesSelector(
  owners: readonly BotHomeOwner[]
): (state: AppState) => FolderWorkspace[] {
  let last: { folders: readonly FolderWorkspace[]; homes: FolderWorkspace[] } | null = null
  return (state) => {
    const folders = selectFolderWorkspaces(state) ?? NO_FOLDERS
    if (!last || last.folders !== folders) {
      last = { folders, homes: folders.filter((folder) => isHome(folder, owners)) }
    }
    return last.homes
  }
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

/** Whether the host must sign in to Orca again before its bots hear anything; re-read on its bots change. */
export function useConnectorNeedsSignIn(hostId: ExecutionHostId): boolean {
  return useCatalogRead((): boolean => readConnectorNeedsSignIn(hostId))
}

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
  return useAppStore(botsEnabled)
}

/** `useBotsEnabled` for code outside React. */
export function readBotsEnabled(): boolean {
  return botsEnabled(useAppStore.getState())
}

function botsEnabled(state: AppState): boolean {
  return selectBotsEnabled(state)
}

type BotRpcOptions = Parameters<typeof callRuntimeRpc>[3]

/** Makes the bot on `hostId`; it answers stamped with that host, so calls about it go there. */
export async function createBot(
  hostId: ExecutionHostId,
  params: BotCreateParams,
  options?: BotRpcOptions
): Promise<Bot> {
  const target = botHostTarget(hostId)
  const { bot } = await callRuntimeRpc<{ bot: Bot }>(target, 'bots.create', params, options)
  await refreshBotHost(hostId)
  return stampBotHost(hostId, bot)
}

const launchUpdates = new Map<string, Promise<void>>()

export async function updateBot(
  target: BotRef & Partial<Pick<Bot, 'agent'>>,
  updates: BotUpdateParams['updates']
): Promise<Bot> {
  const endUpdate = beginBotHostUpdate(target.hostId)
  try {
    // Profile and agent changes can clear launch picks; save them in the same order as model edits.
    const changesLaunch =
      updates.hermesProfile !== undefined ||
      updates.agent !== undefined ||
      updates.launch !== undefined
    return await (changesLaunch
      ? runKeyedSerializedOperation(launchUpdates, botRefKey(target), () =>
          saveBotUpdate(target, updates)
        )
      : saveBotUpdate(target, updates))
  } finally {
    await endUpdate()
  }
}

async function saveBotUpdate(
  target: Parameters<typeof updateBot>[0],
  updates: BotUpdateParams['updates']
): Promise<Bot> {
  const { hostId } = target
  if (updates.launch !== undefined && updates.agent === undefined && target.agent !== undefined) {
    const current = readHostBots(hostId).find((bot) => bot.id === target.id)
    // A confirmed switch may have saved before this pick from the old agent reached the queue.
    if (current && current.agent !== target.agent) {
      return current
    }
  }
  const waitForSetup = updates.hermesProfile !== undefined || updates.agent !== undefined
  const publishUpdate = (patch: BotUpdateParams['updates']): void => {
    const bots = readHostBots(hostId).map((bot) =>
      bot.id === target.id ? applyBotUpdates(bot, patch) : bot
    )
    publish(bots, undefined, hostId)
  }
  if (!waitForSetup) {
    publishUpdate(updates)
  }
  const { bot } = await callBotRpc<{ bot: Bot }>(target, 'bots.update', {
    botId: target.id,
    updates
  })
  if (waitForSetup) {
    // Only publish the saved launch configuration here; other optimistic edits may still be pending.
    publishUpdate({
      ...(updates.hermesProfile !== undefined ? { hermesProfile: bot.hermesProfile ?? null } : {}),
      ...(updates.agent !== undefined ? { agent: bot.agent } : {}),
      ...(updates.launch !== undefined ? { launch: bot.launch ?? null } : {})
    })
  }
  return stampBotHost(hostId, bot)
}

/** Takes a fact out of the bot's MEMORY.md on its host, so no turn end puts it back. */
export async function forgetBotMemory(bot: BotRef, fact: string): Promise<void> {
  await callBotRpc(bot, 'bots.memory.forget', { botId: bot.id, fact })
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
  const { rows } = await callBotRpc<{ rows: BotMemoryHistoryView[] }>(bot, 'bots.memory.history', {
    botId: bot.id
  })
  return rows
}

/** Undoes one change; false when the file no longer had anything of it to undo. */
export const undoBotMemoryChange = (bot: BotRef, id: string): Promise<boolean> =>
  callBotRpc<{ undone: boolean }>(bot, 'bots.memory.undo', { botId: bot.id, id }).then(
    ({ undone }) => undone
  )

/** A new conversation with the bot beside its Chat, on its agent or `agent`, with its preamble. */
export const startBotSession = (
  bot: BotRef,
  params: Omit<BotSessionStartParams, 'botId'>
): Promise<string> =>
  callBotRpc<{ sessionId: string }>(bot, 'bots.session.start', { ...params, botId: bot.id }).then(
    ({ sessionId }) => sessionId
  )

/** Tells the bot of a workspace the owner handed it, already under its home; the chat it was told in. */
export const takeOverWorkspace = (
  bot: BotRef,
  params: Omit<BotTakeOverParams, 'botId'>
): Promise<string> =>
  callBotRpc<{ sessionId: string }>(bot, 'bots.takeOver', { ...params, botId: bot.id }).then(
    ({ sessionId }) => sessionId
  )

export {
  readBotAvatarPng,
  readBotAvatarUpload,
  readBotGenerationRevision,
  uploadBotAvatar
} from './bot-avatar-rpc'

export const deleteBot = async (
  bot: BotRef,
  params: Omit<BotDeleteParams, 'botId'> = {}
): Promise<void> => {
  await callBotRpc(bot, 'bots.delete', { ...params, botId: bot.id })
  await refreshBotHost(bot.hostId)
}
