// Each agent's own work as its host classes it for this reader (`bots.chats.own`): its side chats, and
// the work that is someone else's. Read once per host for every agent's row (then only for the agents
// a change names). Every status count of an agent reads it through here, so it shows only the
// reader's own work; opening doesn't, and neither do lists, except the desktop sidebar's live chats
// without tabs.
import { useCallback, useMemo, useSyncExternalStore } from 'react'
import type { BotRowLineChat } from '../../../shared/bots/sidebar/bot-row-line'
import {
  botChatIsOthers,
  botOthersWorkScope,
  botStatusWorkers,
  type BotOthersWork,
  type BotOthersWorkScope
} from '../../../shared/bots/sharing/bot-others-work'
import { BOT_CHATS_OWN_MAX_IDS } from '../../../shared/rpc-contract/bots-params'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { Worktree } from '../../../shared/worktree/types'
import { readBots, readHostBots, subscribeToBotChanges } from './bot-catalog-snapshot'
import { createBotHostPerBotRead } from './bot-host-per-bot-read'
import type { BotRef } from './bot-hosts'
import { isWorkspaceOwnedByThisWindow } from './workspace/ownership/window-ownership-client'

function isBotOwnedByThisWindow(hostId: ExecutionHostId, botId: string): boolean {
  const bot = readHostBots(hostId).find((entry) => entry.id === botId)
  return !bot || isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), hostId)
}

function ownsAnyBotOnHost(hostId: ExecutionHostId): boolean {
  const bots = readHostBots(hostId)
  return (
    bots.length === 0 ||
    bots.some((bot) =>
      isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), hostId)
    )
  )
}

export type BotOwnWork = {
  /** Its own side chats; undefined when it has none. */
  chats?: readonly BotRowLineChat[]
  /** Its work that is someone else's; undefined when none, and from an older host. */
  others?: BotOthersWork
}

type Answer = {
  chats: Record<string, BotRowLineChat[]>
  othersWork?: Record<string, BotOthersWork>
}

type OwnableChat = Parameters<typeof botChatIsOthers>[0]

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

const EMPTY_PANE_KEYS: ReadonlySet<string> = new Set()
const paneKeysByHost = new WeakMap<Readonly<Record<string, BotOwnWork>>, ReadonlySet<string>>()
let cachedPaneKeys: ReadonlySet<string> | undefined

const ownWork = createBotHostPerBotRead<BotOwnWork, Answer>({
  method: 'bots.chats.own',
  // A chat's record (created, renamed, ended), a thread link turning it into a thread, or a worker.
  kinds: ['chats', 'threads', 'bot', 'workers'],
  pick: (answer) => {
    const ids = new Set([...Object.keys(answer.chats), ...Object.keys(answer.othersWork ?? {})])
    return Object.fromEntries(
      [...ids].map((id) => [id, { chats: answer.chats[id], others: answer.othersWork?.[id] }])
    )
  },
  same: (a, b) => sameJson(a.chats, b.chats) && sameJson(a.others, b.others),
  onPublish: (before, after, wanted) => {
    if (!cachedPaneKeys) {
      return
    }
    const ids =
      wanted === 'all' ? new Set([...Object.keys(before ?? {}), ...Object.keys(after)]) : wanted
    for (const id of ids) {
      const previous = before?.[id]?.others?.paneKeys
      const next = after[id]?.others?.paneKeys
      if (
        previous !== next &&
        (previous?.length !== next?.length || previous?.some((key, index) => key !== next?.[index]))
      ) {
        cachedPaneKeys = undefined
        return
      }
    }
    const hostKeys = before && paneKeysByHost.get(before)
    if (hostKeys) {
      paneKeysByHost.set(after, hostKeys)
    }
  },
  scoped: { maxIds: BOT_CHATS_OWN_MAX_IDS },
  shouldReadBot: isBotOwnedByThisWindow,
  shouldReadHost: ownsAnyBotOnHost
})

/** Undefined until read, and from a host without the method. */
export function useBotOwnChats(bot: BotRef | null): readonly BotRowLineChat[] | undefined {
  return ownWork.useValue(bot)?.chats
}

/** The bot's side chats (a host lists only bots that have some); undefined while not known for
 *  sure: unanswered, failed, a change still being read, or nothing listening. Never starts a read. */
export function readBotOwnChats(bot: BotRef): readonly BotRowLineChat[] | undefined {
  const read = ownWork.peek(bot)
  return read && (read.value?.chats ?? [])
}

export function useConfirmedBotOthersWorkScope(bot: BotRef): BotOthersWorkScope | null {
  const work = ownWork.useCurrent(bot)
  return useMemo(() => (work === null ? null : botOthersWorkScope(work?.others)), [work])
}

/** What of the agent's work is someone else's, for its status to leave out. */
export function useBotOthersWorkScope(bot: BotRef | null): BotOthersWorkScope {
  const others = ownWork.useValue(bot)?.others
  return useMemo(() => botOthersWorkScope(others), [others])
}

/** Whether a chat is known to be the reader's own: none is until the bot's host has answered. */
export function useBotOwnsChat(bot: BotRef | null) {
  const answered = ownWork.useAnswered(bot)
  const scope = useBotOthersWorkScope(bot)
  return useCallback(
    (chat: OwnableChat) => answered && !botChatIsOthers(chat, scope),
    [answered, scope]
  )
}

const placeOf = (worker: Pick<Worktree, 'id' | 'hostId'>) => ({
  id: worker.id,
  hostId: worker.hostId
})

/** The workers among `workers` whose status the agent shows its reader (`botStatusWorkers`). */
export function useBotStatusWorkers<W extends Pick<Worktree, 'id' | 'hostId'>>(
  bot: BotRef | null,
  workers: readonly W[]
): readonly W[] {
  const scope = useBotOthersWorkScope(bot)
  return useMemo(
    () => (bot ? botStatusWorkers(workers, placeOf, bot.hostId, scope) : workers),
    [workers, bot, scope]
  )
}

/** `useBotStatusWorkers` for many agents at once, each with its workers. */
export function useBotsStatusWorkers<W extends Pick<Worktree, 'id' | 'hostId'>>(
  entries: readonly { bot: BotRef | null; workers: readonly W[] }[]
): (readonly W[])[] {
  const hasOwnedBots = entries.some((entry) => entry.bot !== null)
  const all = ownWork.useAll(hasOwnedBots, (values) => values)
  return useMemo(
    () =>
      entries.map(({ bot, workers }) =>
        bot
          ? botStatusWorkers(
              workers,
              placeOf,
              bot.hostId,
              botOthersWorkScope(all.get(bot.hostId)?.[bot.id]?.others)
            )
          : workers
      ),
    [entries, all]
  )
}

export const readBotOthersWorkScope = (bot: BotRef) =>
  botOthersWorkScope(ownWork.lastValue(bot)?.others)

function hostOthersPaneKeys(values?: Readonly<Record<string, BotOwnWork>>): ReadonlySet<string> {
  if (!values) {
    return EMPTY_PANE_KEYS
  }
  const cached = paneKeysByHost.get(values)
  if (cached) {
    return cached
  }
  const collected = new Set(Object.values(values).flatMap((e) => e.others?.paneKeys ?? []))
  const keys = collected.size > 0 ? collected : EMPTY_PANE_KEYS
  paneKeysByHost.set(values, keys)
  return keys
}

function allOthersPaneKeys(
  all: ReadonlyMap<ExecutionHostId, Readonly<Record<string, BotOwnWork>>>
): ReadonlySet<string> {
  if (all.size === 0) {
    return EMPTY_PANE_KEYS
  }
  if (cachedPaneKeys) {
    return cachedPaneKeys
  }
  if (all.size === 1) {
    cachedPaneKeys = hostOthersPaneKeys(all.values().next().value)
  } else {
    const combined = new Set([...all.values()].flatMap((v) => [...hostOthersPaneKeys(v)]))
    cachedPaneKeys = combined.size > 0 ? combined : EMPTY_PANE_KEYS
  }
  return cachedPaneKeys
}

export function useAllBotOthersWorkPaneKeys(): ReadonlySet<string> {
  const hasBots = useSyncExternalStore(
    subscribeToBotChanges,
    () => readBots().length > 0,
    () => false
  )
  return ownWork.useAll(hasBots, allOthersPaneKeys)
}
