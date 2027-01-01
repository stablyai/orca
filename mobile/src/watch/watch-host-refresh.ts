import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { WatchFeedItem, WatchUsage } from './watch-contract'
import type { WatchHostActivity } from './watch-host-activity'
import { createWatchPromptDelivery } from './watch-prompt-delivery'
import { mergeWatchThreadChats } from './watch-thread-target'
import {
  assembleWatchSources,
  readWatchPrompts,
  readWatchWorktrees,
  watchFeedItemFromNotification,
  type WatchStoredPrompt,
  type WatchWorktreeRow
} from './watch-host-snapshot-read'

const FEED_MEMORY = 40

export function pushWatchFeed(
  feed: WatchFeedItem[],
  hostId: string,
  data: unknown,
  now: number
): boolean {
  const item = watchFeedItemFromNotification(hostId, data, now)
  if (!item) {
    return false
  }
  feed.push(item)
  if (feed.length > FEED_MEMORY) {
    feed.splice(0, feed.length - FEED_MEMORY)
  }
  return true
}

export async function commitWatchHostRefresh(input: {
  hostId: string
  client: RpcClient
  generation: number
  generations: ReadonlyMap<string, number>
  currentClient: () => RpcClient | undefined
  rows: Map<string, WatchWorktreeRow[]>
  prompts: Map<string, WatchStoredPrompt[]>
  answered: Set<string>
  publish: () => void
  worktreesReady?: Set<string>
  flushPrompts?: () => void
}): Promise<void> {
  const started = input.client.getGeneration?.()
  const [nextRows, nextPrompts] = await Promise.all([
    readWatchWorktrees(input.client),
    readWatchPrompts(input.client, input.hostId)
  ])
  if (
    input.generations.get(input.hostId) !== input.generation ||
    input.currentClient() !== input.client ||
    (started !== undefined && input.client.getGeneration?.() !== started)
  ) {
    return
  }
  if (nextRows.ok) {
    input.rows.set(input.hostId, nextRows.rows)
  }
  if (input.worktreesReady) {
    if (nextRows.ok) {
      input.worktreesReady.add(input.hostId)
    } else {
      input.worktreesReady.delete(input.hostId)
    }
  }
  if (nextRows.ok) {
    input.flushPrompts?.()
  }
  if (nextPrompts) {
    const prefix = `${input.hostId}\0`
    for (const key of input.answered) {
      if (
        key.startsWith(prefix) &&
        !nextPrompts.some((prompt) => prompt.promptId === key.slice(prefix.length))
      ) {
        input.answered.delete(key)
      }
    }
    input.prompts.set(
      input.hostId,
      nextPrompts.filter((prompt) => !input.answered.has(`${input.hostId}\0${prompt.promptId}`))
    )
  }
  if (nextRows.ok || nextPrompts) {
    input.publish()
  }
}

export function watchLiveSources(input: {
  activity: Iterable<WatchHostActivity>
  hosts: Iterable<{ hostId: string; client?: RpcClient }>
  rows: Map<string, WatchWorktreeRow[]>
  prompts: Map<string, WatchStoredPrompt[]>
  feed: WatchFeedItem[]
  usage: Iterable<WatchUsage[]>
}) {
  const entries = [...input.activity]
  const live = assembleWatchSources({
    hosts: [...input.hosts].flatMap((host) =>
      host.client ? [{ hostId: host.hostId, client: host.client }] : []
    ),
    rows: input.rows,
    prompts: input.prompts,
    feed: input.feed
  })
  return {
    ...live,
    chats: mergeWatchThreadChats(
      live.chats,
      entries.flatMap((entry) => entry.chats),
      live.feed
    ),
    items: entries.flatMap((entry) => entry.items),
    bots: entries.flatMap((entry) => entry.bots),
    needsYou: entries.flatMap((entry) => entry.needsYou),
    usage: [...input.usage].flat()
  }
}

export function startWatchPromptDelivery(
  hosts: ReadonlyMap<string, { connection: string }>,
  ready: ReadonlySet<string>,
  deliver: Parameters<typeof createWatchPromptDelivery>[0]['deliver']
) {
  return createWatchPromptDelivery({
    connectionOf: (hostId) => hosts.get(hostId)?.connection,
    worktreesReady: (hostId) => ready.has(hostId),
    deliver
  })
}
