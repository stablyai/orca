import * as z from 'zod'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { HomeBotRow, HomeBots } from '../bots/home-bot-rows'

const botWidgetStateSchema = z.enum(['needsYou', 'working', 'idle', 'unknown'])
export type BotWidgetState = z.infer<typeof botWidgetStateSchema>

const botWidgetBotSchema = z.object({
  /** The Home row's key: one bot on one computer, whichever paired computer reaches it. */
  key: z.string(),
  botId: z.string(),
  pairedHostId: z.string(),
  /** The computer the bot runs on: the paired one, or a server reached through it. */
  computerKey: z.string(),
  /** That computer's own id, the same by every route to it; absent from an older Orca. */
  installationId: z.string().optional(),
  name: z.string(),
  /** What Edit Widget stores and shows for this bot, so it stays the same when the bot is renamed. */
  pick: z.string(),
  state: botWidgetStateSchema,
  offline: z.boolean(),
  /** When the computer last answered with this state; 0 when it never has. */
  seenAt: z.number(),
  activityAt: z.number()
})
export type BotWidgetBot = z.infer<typeof botWidgetBotSchema>

/** The only bot facts that leave the app: names, ids and states, never what a chat or person said. */
export const botWidgetSnapshotSchema = z.object({ bots: z.array(botWidgetBotSchema) })
export type BotWidgetSnapshot = z.infer<typeof botWidgetSnapshotSchema>

export const EMPTY_BOT_WIDGET_SNAPSHOT: BotWidgetSnapshot = { bots: [] }

/** Edit Widget's "no pick". It shows the stored value itself, so this is a word, not an id. */
export const BOT_WIDGET_AUTOMATIC = 'Automatic'

export type BotWidgetSource = {
  bots: Pick<HomeBots, 'rows' | 'computers'>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
}

/** When a computer last confirmed its bots' states, or null while an answer they need is missing. */
function provenAt(
  row: Extract<HomeBotRow, { kind: 'bot' }>,
  info: HostWorktreeInfo | undefined,
  listReadAt: number | undefined
): number | null {
  if (listReadAt === undefined) {
    return null
  }
  if ((row.itemsNeedingYou ?? 0) > 0) {
    return listReadAt
  }
  if (row.dot === null || agentsUnread(info, row.executionHost)) {
    return null
  }
  // Without its agents a live bot reads as idle, so an unread or failed agent list proves nothing.
  // The older of the two: a relayed server's list, or one whose re-read failed, can lag its agents.
  return info?.agents && info.countsProvenAt !== undefined && !info.catalogUnavailable
    ? Math.min(listReadAt, info.countsProvenAt)
    : null
}

function agentsUnread(info: HostWorktreeInfo | undefined, executionHost: string): boolean {
  const unread = info?.unreadRelayedHosts
  return (
    executionHost !== LOCAL_EXECUTION_HOST_ID &&
    (unread === 'all' || unread?.includes(executionHost) === true)
  )
}

function pickFor(name: string, hostLabel: string, used: ReadonlySet<string>): string {
  const options = [name, `${name} (${hostLabel})`]
  const free = options.find((option) => option !== '' && !used.has(option))
  if (free !== undefined) {
    return free
  }
  let count = 2
  while (used.has(`${options[1]} ${count}`)) {
    count += 1
  }
  return `${options[1]} ${count}`
}

/** Needs you first, then the most recently active; an offline bot's old ask doesn't jump the list. */
function compareBots(a: BotWidgetBot, b: BotWidgetBot): number {
  const asks = (bot: BotWidgetBot) => Number(bot.state === 'needsYou' && !bot.offline)
  return (
    asks(b) - asks(a) ||
    b.activityAt - a.activityAt ||
    a.name.localeCompare(b.name) ||
    (a.key < b.key ? -1 : 1)
  )
}

/** Live rows replace a bot's entry. One whose computer hasn't answered keeps its last state and time. */
export function buildBotWidgetSnapshot(
  { bots: { rows, computers }, worktreeInfo }: BotWidgetSource,
  previous: BotWidgetSnapshot
): BotWidgetSnapshot {
  const live = new Map(
    computers.flatMap((entry) =>
      // A failed read with nothing kept is "live" too, but it answered nothing.
      entry.mode === 'live' &&
      (entry.answer.kind === 'bots' || entry.answer.kind === 'no-capability')
        ? [[entry.key, entry.readAt]]
        : []
    )
  )
  const listed = new Set(computers.map((entry) => entry.key))
  const installs = new Map(computers.map((entry) => [entry.key, entry.installationId]))
  const liveInstalls = new Set([...live.keys()].map((key) => installs.get(key)))
  // One computer reached another way (paired directly, then through a relay) lists its bots under new keys.
  const continued = new Set<BotWidgetBot>()
  const next = new Map<string, BotWidgetBot>()
  const used = new Set([BOT_WIDGET_AUTOMATIC, ...previous.bots.map((bot) => bot.pick)])
  for (const row of rows) {
    if (row.kind !== 'bot') {
      continue
    }
    const installationId = installs.get(row.computerKey)
    const same = previous.bots.filter(
      (bot) =>
        bot.key === row.key ||
        (installationId !== undefined &&
          bot.installationId === installationId &&
          bot.botId === row.bot.id)
    )
    same.forEach((bot) => continued.add(bot))
    const last = same.find((bot) => bot.key === row.key) ?? same[0]
    const seenAt = provenAt(row, worktreeInfo[row.pairedHostId], live.get(row.computerKey))
    if (seenAt === null && !last && !row.offline) {
      continue
    }
    const pick = last?.pick ?? pickFor(row.title, row.hostLabel, used)
    used.add(pick)
    next.set(row.key, {
      key: row.key,
      botId: row.bot.id,
      pairedHostId: row.pairedHostId,
      computerKey: row.computerKey,
      ...(installationId === undefined ? {} : { installationId }),
      name: row.title,
      pick,
      offline: row.offline === true,
      activityAt: Math.max(row.activityAt, last?.activityAt ?? 0),
      ...(seenAt === null
        ? { state: last?.state ?? 'unknown', seenAt: last?.seenAt ?? 0 }
        : {
            state:
              row.needsYou > 0 || row.dot === 'permission'
                ? 'needsYou'
                : row.dot === 'working'
                  ? 'working'
                  : 'idle',
            seenAt
          })
    })
  }
  for (const bot of previous.bots) {
    // A computer that answered without this bot no longer has it; one still connecting may. A server
    // its paired computer no longer lists will never answer.
    const gone =
      continued.has(bot) ||
      live.has(bot.computerKey) ||
      (bot.installationId !== undefined && liveInstalls.has(bot.installationId)) ||
      (live.has(hostBotsKey(bot.pairedHostId)) && !listed.has(bot.computerKey))
    if (!next.has(bot.key) && !gone) {
      next.set(bot.key, bot)
    }
  }
  return { bots: [...next.values()].sort(compareBots) }
}

export function keepBotWidgetHosts(
  snapshot: BotWidgetSnapshot,
  keeps: (pairedHostId: string) => boolean
): BotWidgetSnapshot {
  return { bots: snapshot.bots.filter((bot) => keeps(bot.pairedHostId)) }
}

// A quiet computer re-proves the same states often; the widget's clock may lag it by this much.
const REDATE_AFTER_MS = 60_000

/** Whether the widget would show something different enough to redraw. */
export function botWidgetSnapshotChanged(
  previous: BotWidgetSnapshot,
  next: BotWidgetSnapshot
): boolean {
  return (
    previous.bots.length !== next.bots.length ||
    next.bots.some((bot, at) => {
      const last = previous.bots[at]
      return (
        last.key !== bot.key ||
        last.installationId !== bot.installationId ||
        last.pairedHostId !== bot.pairedHostId ||
        last.name !== bot.name ||
        last.state !== bot.state ||
        last.offline !== bot.offline ||
        bot.seenAt - last.seenAt >= REDATE_AFTER_MS
      )
    })
  )
}
