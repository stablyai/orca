import { botItemEventId, botItemLinksOnePerChain, type BotItem } from '#shared/bots/items/bot-items'

export const BOT_ITEM_RECENT_EVENTS = 10
export const BOT_OWNER_ITEM_CHECK =
  "For old reminders, first confirm the item belongs to this bot and its owner in `orca bot item list --all`. Only then check `orca bot item show <n> --json` (--after for more) for the latest decision, reply and worker state. Cite sources and times. Say what you can't verify."

type CommentStamp = { id: number; at: number }
export type BotItemRecentComments = Record<string, { owner: CommentStamp; bot?: CommentStamp }>

/** Pointers for owner turns. A comment alone doesn't establish acceptance of an instruction. */
export function botItemActivityNote(
  item: Pick<BotItem, 'uid' | 'links'>,
  comments: BotItemRecentComments
): string {
  const pair = Object.hasOwn(comments, item.uid) ? comments[item.uid] : undefined
  if (!pair && !item.links.length) {
    return ''
  }
  const stamp = ({ id, at }: CommentStamp) => `${botItemEventId(id)} ${new Date(at).toISOString()}`
  const owner = pair ? ` · owner comment ${stamp(pair.owner)}` : ''
  const bot = pair?.bot ? ` · bot comment ${stamp(pair.bot)}` : ''
  const states = new Map<string, number>()
  let latest = 0
  let phase = ''
  for (const link of botItemLinksOnePerChain(item.links)) {
    if (link.kind === 'dispatch') {
      states.set(link.state, (states.get(link.state) ?? 0) + 1)
      const at = link.settledAt ?? (link.neverStarted ? null : link.startedAt)
      if (at && at > latest) {
        latest = at
        phase = link.settledAt == null ? 'start' : 'end'
      }
    }
  }
  const workers = [...states].map(([state, count]) => `${count} ${state}`).join(', ')
  const when = latest ? ` (last ${phase} ${new Date(latest).toISOString()})` : ''
  return `${owner}${bot}${workers ? ` · workers: ${workers}${when}` : ''}`
}
