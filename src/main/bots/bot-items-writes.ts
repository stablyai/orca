// A bot commenting, closing and linking its own items (comments go on closed items too, and from the
// bot that made one with `--for`; the rest only on open ones), any agent linking its own work to any
// open item, and Orca linking a worker started for an item.
import {
  isOpenBotItemStatus,
  type BotItemActor,
  type BotItemCommentImage
} from '../../shared/bots/bot-items'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import { BotItemError } from './bot-item-error'
import { assertBotItemVersion, BotItemsEdits } from './bot-items-edits'
import { assertBotItemAttach } from './bot-items-tables'
import {
  assertBotItemText,
  linkWords,
  mailsItemChat,
  uniqueBotItemLinks,
  type BotItemBotActor,
  type BotItemLinkInput,
  type BotItemOwnerActor,
  type BotItemWriteOutcome
} from './bot-items-input'
import type { ItemWaitEnded, ItemWaitFacts } from '../../shared/automations/item-wait-events'
import { eventRecordOf, relativeFileLinkResolutions } from './bot-items-rows'
import type {
  BotItemReassignOptions,
  BotItemReassignTarget,
  BotItemRecord
} from './bot-items-schema'

/** Orca's own wait: every worker on the item stopped on its agent's usage limit. */
export const BOT_ITEM_USAGE_LIMIT_WAIT = 'usage-limit'

export class BotItemsWrites extends BotItemsEdits {
  /** `images` were admitted and claimed on the host first; attachments alone make a comment. */
  comment(
    uid: string,
    commentText: string,
    actor: BotItemBotActor,
    images: readonly BotItemCommentImage[] = [],
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('text', commentText)
    if (!commentText.trim() && images.length === 0) {
      throw new BotItemError('invalid_argument', 'A comment needs its text.')
    }
    return this.transaction(() => {
      const item = this.requireItem(uid)
      const maker = actor.botId !== item.ownerBotId && actor.botId === item.madeBy?.botId
      // The bot that made it with `--for` comments too, through its caller's bot request, which is
      // the comment's mail.
      if (actor.botId !== item.ownerBotId && !maker) {
        throw new BotItemError(
          'not_owner',
          `Item ${item.number} belongs to another bot. Read it, or ask its bot.`
        )
      }
      const mail = !maker && mailsItemChat(item, actor)
      const data = { text: commentText, ...(images.length > 0 ? { images } : {}) }
      const eventId = this.appendEvent(uid, 'commented', actor, data, mail, now)
      return { uid, eventId }
    })
  }

  /** Done with an optional note, or canceled with a reason. */
  close(
    uid: string,
    to: 'done' | 'canceled',
    note: string | undefined,
    actor: BotItemBotActor,
    /** Whom the closing chat acts for, kept on the close. */
    actsFor?: readonly BotRequestAsker[],
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('note', note)
    if (to === 'canceled' && !note?.trim()) {
      throw new BotItemError('invalid_argument', 'Canceling needs a reason: --reason "..."')
    }
    return this.transaction(() => {
      const item = this.requireItem(uid)
      this.requireOwnerWrite(item, actor)
      this.writeStatus(uid, to, null, actor, now, note ?? null)
      const data = {
        from: item.status,
        to,
        ...(note ? { note } : {}),
        ...(actsFor ? { actsFor } : {})
      }
      const mail = mailsItemChat(item, actor)
      return { uid, eventId: this.appendEvent(uid, 'status', actor, data, mail, now) }
    })
  }

  /** `startedBy`: the agent whose chat started each linked Dispatch, as orchestration records it. */
  link(
    uid: string,
    links: readonly BotItemLinkInput[],
    actor: BotItemBotActor,
    startedBy: Readonly<Record<string, string | null>> = {},
    now = Date.now(),
    /** Linked automations' names and triggers, kept for the Activity once they are gone. */
    automations: readonly ItemWaitFacts[] = []
  ): BotItemWriteOutcome {
    return this.transaction(() => {
      const item = this.requireItem(uid)
      assertBotItemAttach(item, actor, links, (dispatchId) => startedBy[dispatchId] ?? null)
      const existing = this.links(uid)
      const fresh = uniqueBotItemLinks(links).filter(
        (link) => !existing.some((entry) => entry.kind === link.kind && entry.ref === link.ref)
      )
      if (fresh.length === 0) {
        return { uid, eventId: null, unchanged: true }
      }
      const mail = mailsItemChat(item, actor)
      const kept = automations.filter((facts) =>
        fresh.some((link) => link.kind === 'automation' && link.ref === facts.id)
      )
      const data = {
        links: fresh.map(linkWords),
        ...(kept.length > 0 ? { automations: kept } : {})
      }
      let eventId = this.appendEvent(uid, 'linked', actor, data, mail, now)
      this.insertLinks(uid, fresh, eventId)
      // A worker its own bot links picks a Waiting item back up.
      if (
        item.status === 'waiting' &&
        actor.botId === item.ownerBotId &&
        fresh.some((link) => link.kind === 'dispatch')
      ) {
        eventId = this.moveToWorking(item, actor, mail, now)
      }
      return { uid, eventId }
    })
  }

  /** A worker started for an item (`worker-start --item`): linked once, and when the item's own agent
   *  started it, Planned, Waiting or Needs you with no open question moves to In progress; anyone else's never moves it. A
   *  closed item takes no link (a retry keeps its first start's item). `starter`: the starting agent and chat, whose write it is, as
   *  `item link` would be; Orca's own catch-up when that chat is unknown. */
  linkStartedWorker(
    uid: string,
    dispatchId: string,
    starter: { botId: string | null; chatId: string | null },
    now = Date.now()
  ): number | null {
    return this.transaction(() => {
      const item = this.get(uid)
      if (
        !item ||
        !isOpenBotItemStatus(item.status) ||
        this.links(uid).some((l) => l.kind === 'dispatch' && l.ref === dispatchId)
      ) {
        return null
      }
      const { botId, chatId } = starter
      const actor: BotItemActor =
        botId && chatId ? { kind: 'bot', botId, chatId } : { kind: 'orca', why: 'worker-start' }
      const mail = mailsItemChat(item, actor)
      const links = { links: [`dispatch:${dispatchId}`] }
      let eventId = this.appendEvent(uid, 'linked', actor, links, mail, now)
      this.insertLinks(uid, [{ kind: 'dispatch', ref: dispatchId }], eventId)
      // A question still open keeps the item on its owner: the answer moves it on.
      if (
        botId === item.ownerBotId &&
        (item.status === 'planned' ||
          item.status === 'waiting' ||
          (item.status === 'needs_you' && this.waitingAsk(item) === null))
      ) {
        eventId = this.moveToWorking(item, actor, mail, now)
      }
      return eventId
    })
  }

  /** Orca's usage-limit wait: `text` (when it resets) moves an In progress item to Waiting; null moves
   *  one Orca set Waiting this way back to In progress. Anyone else's status is left alone. */
  usageLimitWait(
    uid: string,
    text: string | null,
    now = Date.now(),
    expectedVersion?: number
  ): number | 'stale' | null {
    return this.transaction(() => {
      const item = this.get(uid)
      if (item && expectedVersion !== undefined && item.version !== expectedVersion) {
        return 'stale'
      }
      const actor: BotItemActor = { kind: 'orca', why: BOT_ITEM_USAGE_LIMIT_WAIT }
      if (item?.status === 'working' && text !== null) {
        return this.moveToWait(item, text, actor, false, now)
      }
      if (item?.status !== 'waiting' || item.waitEvent === null) {
        return null
      }
      const row = this.db.prepare('SELECT * FROM item_events WHERE id = ?').get(item.waitEvent)
      const by = row === undefined ? null : eventRecordOf(row).actor
      if (by?.kind !== 'orca' || by.why !== BOT_ITEM_USAGE_LIMIT_WAIT) {
        return null
      }
      if (text !== null) {
        return text === this.waitText(item) ? null : this.moveToWait(item, text, actor, false, now)
      }
      return this.moveToWorking(item, actor, false, now)
    })
  }

  /** A linked automation ended: one line on each item linking it, owing no mail (its run, if any,
   *  already went to its chat). */
  waitEnded(ended: ItemWaitEnded, now = Date.now()): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
    return this.transaction(() =>
      this.itemsLinking('automation', [ended.id]).flatMap((uid) => {
        const item = this.get(uid)
        if (!item) {
          return []
        }
        this.appendEvent(uid, 'wait_ended', { kind: 'orca', why: 'wait' }, ended, false, now)
        return [{ uid, ownerBotId: item.ownerBotId }]
      })
    )
  }

  /** Items Orca set Waiting for a usage limit, linked to a worker or not. */
  usageLimitWaitUids(): string[] {
    return this.db
      .prepare(
        `SELECT items.uid FROM items JOIN item_events ON item_events.id = items.wait_event
         WHERE items.status = 'waiting' AND json_extract(item_events.actor, '$.kind') = 'orca'
           AND json_extract(item_events.actor, '$.why') = ?`
      )
      .all(BOT_ITEM_USAGE_LIMIT_WAIT)
      .map((row) => String(row.uid))
  }

  private moveToWorking(item: BotItemRecord, actor: BotItemActor, mail: boolean, now: number) {
    this.writeStatus(item.uid, 'working', null, actor, now)
    const moved = { from: item.status, to: 'working' }
    return this.appendEvent(item.uid, 'status', actor, moved, mail, now)
  }

  /** Reassign an open item to another bot (waking it and routing future mail to its chat) or to
   *  the human owner (keeping it on its bot's list without waking any bot). */
  reassign(
    uid: string,
    target: BotItemReassignTarget,
    actor: BotItemBotActor | BotItemOwnerActor,
    options: BotItemReassignOptions = {},
    now = Date.now()
  ): BotItemWriteOutcome & { previousOwnerBotId?: string } {
    assertBotItemText('note', options.note)
    const note = options.note?.trim() || undefined
    return this.transaction(() => {
      const item = this.requireItem(uid)
      if (actor.kind === 'bot') {
        this.requireOwnerWrite(item, actor)
      } else if (!isOpenBotItemStatus(item.status)) {
        const closed = item.status === 'done' ? 'done' : 'canceled'
        throw new BotItemError(
          'item_closed',
          `Item ${item.number} is ${closed}; reopen it before reassigning.`
        )
      }
      assertBotItemVersion(item, options.expectedVersion)
      const from =
        item.assigneeKind === 'owner'
          ? { kind: 'owner' as const }
          : {
              kind: 'bot' as const,
              botId: item.ownerBotId,
              name: options.botNames?.[item.ownerBotId] ?? null
            }
      const to =
        target.kind === 'owner'
          ? { kind: 'owner' as const }
          : { kind: 'bot' as const, botId: target.botId, name: target.name }
      if (
        target.kind === 'owner'
          ? item.assigneeKind === 'owner'
          : item.assigneeKind === null &&
            item.ownerBotId === target.botId &&
            item.chatId === target.chatId
      ) {
        return { uid, eventId: null, unchanged: true }
      }
      let wake = false
      if (target.kind === 'owner') {
        this.db.prepare(`UPDATE items SET assignee_kind = 'owner' WHERE uid = ?`).run(uid)
        const clearOwed = `UPDATE item_events SET mail = 'sent' WHERE item_uid = ? AND kind = 'reassigned' AND mail = 'owed'`
        this.db.prepare(clearOwed).run(uid)
      } else {
        this.endSnooze(uid, actor, now)
        const fromFolder = options.botFolders?.[item.ownerBotId]
        if (target.botId !== item.ownerBotId && fromFolder) {
          const delSql = `DELETE FROM item_links WHERE item_uid = ? AND kind = 'file' AND ref = ?`
          const insSql = `INSERT OR IGNORE INTO item_links (item_uid, kind, ref, added_event) VALUES (?, 'file', ?, ?)`
          const [del, ins] = [this.db.prepare(delSql), this.db.prepare(insSql)]
          for (const r of relativeFileLinkResolutions(this.links(uid), fromFolder)) {
            del.run(uid, r.oldRef)
            ins.run(uid, r.nextRef, r.addedEvent)
          }
        }
        const sql = `UPDATE items SET owner_bot_id = ?, chat_id = ?, source = ?, assignee_kind = NULL WHERE uid = ?`
        this.db.prepare(sql).run(target.botId, target.chatId, JSON.stringify(target.source), uid)
        wake = !(
          actor.kind === 'bot' &&
          actor.botId === target.botId &&
          actor.chatId === target.chatId
        )
      }
      const data = { from, to, ...(note ? { note } : {}) }
      const eventId = this.appendEvent(uid, 'reassigned', actor, data, wake, now)
      return {
        uid,
        eventId,
        ...(target.kind === 'bot' ? { previousOwnerBotId: item.ownerBotId } : {})
      }
    })
  }

  /** Orca's own line on an item, such as why a worker started for it had to start in a terminal.
   *  It mails no chat: the starter already read the same reason in its receipt. */
  orcaComment(uid: string, text: string, why: string, now = Date.now()): BotItemWriteOutcome {
    assertBotItemText('text', text)
    return this.transaction(() => {
      this.requireItem(uid)
      const eventId = this.appendEvent(
        uid,
        'commented',
        { kind: 'orca', why },
        { text },
        false,
        now
      )
      return { uid, eventId }
    })
  }
}
