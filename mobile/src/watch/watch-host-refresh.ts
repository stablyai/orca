import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { WatchFeedItem } from './watch-contract'
import {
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
  if (nextRows) {
    input.rows.set(input.hostId, nextRows)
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
  if (nextRows || nextPrompts) {
    input.publish()
  }
}
