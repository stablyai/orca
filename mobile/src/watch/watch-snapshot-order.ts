import type { WatchBot, WatchNeed, WatchSession } from './watch-contract'

const BOT_THREADS_LIMIT = 12

export function watchActivityRank(status: string | undefined): number {
  return status === 'needs-input' || status === 'needs-you' ? 0 : status === 'working' ? 1 : 2
}

export function compareWatchSessions(
  a: Pick<WatchSession, 'status' | 'updatedAt'>,
  b: Pick<WatchSession, 'status' | 'updatedAt'>
): number {
  return watchActivityRank(a.status) - watchActivityRank(b.status) || b.updatedAt - a.updatedAt
}

export function orderWatchBots(
  bots: readonly WatchBot[],
  needs: readonly WatchNeed[] | undefined,
  sessions: ReadonlyMap<string, WatchSession>,
  aliases: ReadonlyMap<string, string>
): WatchBot[] {
  const botsWithNeeds = new Set(needs?.map((row) => JSON.stringify([row.hostId, row.botId])))
  return bots
    .map((row) => {
      const threadKeys = new Set(row.threadKeys?.map((key) => aliases.get(key) ?? key))
      const threads = [...threadKeys]
        .flatMap((key) => sessions.get(key) ?? [])
        .sort(compareWatchSessions)
      const rank = botsWithNeeds.has(JSON.stringify([row.hostId, row.botId]))
        ? 0
        : Math.min(watchActivityRank(row.status), watchActivityRank(threads[0]?.status))
      return {
        ...row,
        status: rank === 0 ? 'needs-you' : rank === 1 ? 'working' : row.status,
        ...(row.threadKeys
          ? { threadKeys: threads.slice(0, BOT_THREADS_LIMIT).map(({ key }) => key) }
          : {})
      }
    })
    .sort(
      (a, b) =>
        watchActivityRank(a.status) - watchActivityRank(b.status) || b.updatedAt - a.updatedAt
    )
}
