// What an In progress item waits for now, decided here alone: its views only show the last answer. Says
// nothing in doubt. An answer that stops being so sends the item's open views one notice to read again.
import { structuredAgentSessionAgentStatus } from '#shared/agent-session/view/structured-agent-session-agent-status'
import type { AgentSessionStatusSummary } from '#shared/agent-session/agent-session-wire'
import { usageLimitStopOf } from '#shared/bots/core/bot-usage-limit-stop'
import {
  botItemGitHubRef,
  botItemLinkRows,
  type BotItemGitHubRow
} from '#shared/bots/items/bot-item-link-rows'
import { isBotItemLive, isBotItemSnoozed, type BotItem } from '#shared/bots/items/bot-items'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** How old a pull request's read may be to still be said as now. */
const READ_FRESH_MS = 5 * 60_000
/** When an item whose chat still has mail to take in is looked at again. */
const MAIL_AGAIN_MS = 15_000
/** How often an answer given lately is looked at. */
const LOOK_MS = 5_000

export type BotItemNowDeps = {
  /** The chat's session now, which a /clear moves on; null when it is gone or can't be told. */
  sessionOf: (chatId: string) => string | null
  /** Whether mail that will wake the session is still unread; true when that can't be told. */
  mailWaits: (sessionId: string) => Promise<boolean>
  /** What the host's cache says of these pull requests, and how many it knows. */
  prFacts: (urls: readonly string[]) => string
  notify: (item: { uid: string; ownerBotId: string }) => void
}

/** The chat's turn is over, nothing it started still runs, and nothing is due to start it again. */
function isQuiet(chat: AgentSessionStatusSummary | null | undefined, now: number): boolean {
  return (
    chat?.status === 'idle' &&
    chat.hostExecutionPhase !== 'starting' &&
    chat.restartResume?.phase !== 'queued' &&
    chat.restartResume?.phase !== 'starting' &&
    usageLimitStopOf(chat, now) === null &&
    structuredAgentSessionAgentStatus({
      status: chat.status,
      awaitsAnswer: chat.awaitsAnswer,
      childWork: chat.children ?? chat.backgroundTasks
    }).state === 'done'
  )
}

export class BotItemNowLines {
  /** The items read lately, each by the timer that looks whether its answer still holds. */
  private readonly told = new Map<string, ReturnType<typeof setInterval>>()

  constructor(private readonly deps: BotItemNowDeps) {}

  /** `owesMail`: a change of the item is still to be mailed to a chat. */
  async read(item: BotItem, owesMail: boolean): Promise<BotItem['now']> {
    const at = Date.now()
    if (item.status !== 'working' || isBotItemSnoozed(item, at)) {
      this.forget(item.uid)
      return undefined
    }
    const prs = botItemLinkRows(item.links).filter(
      (row): row is BotItemGitHubRow => row.kind === 'github' && row.type === 'pr'
    )
    const session = item.chat.gone ? null : this.deps.sessionOf(item.chat.id)
    const quiet = (): boolean =>
      session !== null &&
      isQuiet(getStructuredAgentSessionHost()?.readStatusSummary(session), Date.now())
    const urls = prs.map(({ url }) => url)
    const facts = (): string => `${quiet()} ${this.deps.prFacts(urls)}`
    const was = facts()
    const open = prs.filter(({ state }) => state !== 'merged' && state !== 'closed')
    const read = open.filter(
      ({ state, checkedAt }) =>
        state === 'open' && checkedAt !== null && at - checkedAt < READ_FRESH_MS
    )
    const pr =
      read.findLast(({ checks }) => checks === 'pending') ??
      read.findLast(({ checks }) => checks === 'failure') ??
      read.at(-1)
    let now: BotItem['now']
    let again = READ_FRESH_MS
    // A running worker's chip says it already.
    if (pr && !isBotItemLive(item)) {
      const kind =
        pr.checks === 'pending'
          ? 'checks'
          : pr.checks === 'failure'
            ? 'checks-failed'
            : 'not-merged'
      now = { kind, pr: botItemGitHubRef(pr) }
      again = (pr.checkedAt ?? at) + READ_FRESH_MS - at
    } else if (
      session !== null &&
      open.length === 0 &&
      !isBotItemLive(item) &&
      !item.links.some(
        (link) =>
          (link.kind === 'automation' && link.active) ||
          (link.kind === 'dispatch' && link.pr?.shown === false)
      ) &&
      quiet()
    ) {
      if (owesMail || (await this.deps.mailWaits(session))) {
        again = MAIL_AGAIN_MS
      } else if (quiet()) {
        now = { kind: 'nothing' }
      }
    }
    this.tell(item, () => facts() === was, again)
    return now
  }

  stop(): void {
    this.told.forEach(clearInterval)
    this.told.clear()
  }

  /** One notice, once `holds` ends or `again` ms pass; a view still open then reads, and is told, anew. */
  private tell({ uid, owner }: BotItem, holds: () => boolean, again: number): void {
    const until = Date.now() + again
    const timer = setInterval(() => {
      if (Date.now() >= until || !holds()) {
        this.forget(uid)
        this.deps.notify({ uid, ownerBotId: owner.botId })
      }
    }, LOOK_MS)
    timer.unref?.()
    this.forget(uid)
    this.told.set(uid, timer)
  }

  private forget(uid: string): void {
    clearInterval(this.told.get(uid))
    this.told.delete(uid)
  }
}
