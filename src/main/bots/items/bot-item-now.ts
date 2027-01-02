import { BoundedMap } from '#shared/collections/bounded-map'
import {
  botItemGitHubRef,
  botItemLinkRows,
  type BotItemGitHubRow
} from '#shared/bots/items/bot-item-link-rows'
import {
  isBotItemLive,
  isBotItemSnoozed,
  type BotItem,
  type BotItemNow
} from '#shared/bots/items/bot-items'
import type { BotItemRecord } from './bot-items-schema'

/** How old a pull request's read may be to still be said as now. */
const READ_FRESH_MS = 5 * 60_000

/** Which pull request an In progress item waits for. A running worker's chip says enough alone, and an
 *  old read or a draft says nothing. */
export function botItemNow(item: BotItem, now = Date.now()): BotItemNow | undefined {
  if (item.status !== 'working' || isBotItemSnoozed(item, now) || isBotItemLive(item)) {
    return undefined
  }
  const open = botItemLinkRows(item.links).filter(
    (row): row is BotItemGitHubRow =>
      row.kind === 'github' &&
      row.type === 'pr' &&
      row.state === 'open' &&
      row.checkedAt !== null &&
      now - row.checkedAt < READ_FRESH_MS
  )
  const kindOf = ({ checks }: BotItemGitHubRow): BotItemNow['kind'] =>
    checks === 'pending' ? 'checks' : checks === 'failure' ? 'checks-failed' : 'not-merged'
  for (const kind of ['checks', 'checks-failed', 'not-merged'] as const) {
    const row = open.findLast((pr) => kindOf(pr) === kind)
    if (row) {
      return { kind, pr: botItemGitHubRef(row) }
    }
  }
  return undefined
}

const lineOf = (now: BotItemNow | undefined): string => (now ? `${now.kind} ${now.pr}` : '')

/** In progress items opened lately, with the line each was sent. When a pull request's new read changes
 *  it, the item is told once: a view still open reads it again, which notes it here anew. */
export class ShownBotItemLines {
  private readonly lines = new BoundedMap<string, { record: BotItemRecord; line: string }>({
    maxEntries: 32
  })
  private unwatch: (() => void) | undefined
  private checking = false
  private again = false

  constructor(
    private readonly deps: {
      views: (records: readonly BotItemRecord[]) => Promise<BotItem[]>
      onPrsRead: (listener: () => void) => (() => void) | undefined
      changed: (items: { uid: string; ownerBotId: string }[]) => void
    }
  ) {}

  shown(record: BotItemRecord, item: BotItem): void {
    if (item.status === 'working') {
      this.lines.set(item.uid, { record, line: lineOf(item.now) })
      this.unwatch ??= this.deps.onPrsRead(() => void this.check())
    }
  }

  stop(): void {
    this.unwatch?.()
    this.unwatch = undefined
    this.lines.clear()
  }

  private async check(): Promise<void> {
    this.again = true
    if (this.checking) {
      return
    }
    this.checking = true
    try {
      while (this.again) {
        this.again = false
        const views = await this.deps.views(this.lines.values().map(({ record }) => record))
        const changed = views.filter((item) => {
          const sent = this.lines.peek(item.uid)
          return sent !== undefined && sent.line !== lineOf(botItemNow(item))
        })
        changed.forEach(({ uid }) => this.lines.delete(uid))
        this.deps.changed(changed.map(({ uid, owner }) => ({ uid, ownerBotId: owner.botId })))
      }
    } catch (error) {
      console.warn('[bots] items: could not check the lines of open items', error)
    } finally {
      this.checking = false
    }
  }
}
