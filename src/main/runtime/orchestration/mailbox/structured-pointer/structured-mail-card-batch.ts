import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { parseBotItemMailOwner } from '#shared/bots/items/bot-item-owner'
import { isBotWishMail } from '#shared/bots/wishes/bot-wish-mail-id'
import { botItemMailImageBlocks } from '../structured-mail/bot-item-mail-images'
import { foldsWhileWorking, isFyi } from '../structured-mail/structured-mail-coalesce'
import type { StructuredMailAdmissionCache } from './structured-mail-admission-cache'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import {
  admitStructuredMailCard,
  type StructuredMailAdmitStep,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'
import { startItemReads } from './structured-mail-report-items'

/** Mail with images goes as its own card so its image attachments stay on that card. */
function solo(message: MessageRow): boolean {
  return botItemMailImageBlocks(message).length > 0
}

/** Mail already offered whole is only pointed at: it folds with its own kind. */
function offered(message: MessageRow): boolean {
  return message.whole_offer_operation_id != null
}

/** Item mail folds only with other non-image item mail of the same owning bot so its item-owner badge and reply note stay intact. */
function sameFoldGroup(a: MessageRow, b: MessageRow): boolean {
  const aItem = a.from_handle === BOT_ITEM_MAIL_SENDER
  const bItem = b.from_handle === BOT_ITEM_MAIL_SENDER
  if (offered(a) !== offered(b) || aItem !== bItem || isBotWishMail(a.id) !== isBotWishMail(b.id)) {
    return false
  }
  if (!aItem) {
    return true
  }
  return (
    (parseBotItemMailOwner(a.payload)?.botId ?? null) ===
    (parseBotItemMailOwner(b.payload)?.botId ?? null)
  )
}

/** Where the first message after `at` that matches stands, or the end of the batch. */
function nextAfter(
  batch: readonly MessageRow[],
  at: number,
  matches: (message: MessageRow) => boolean
): number {
  let index = at + 1
  while (index < batch.length && !matches(batch[index]!)) {
    index++
  }
  return index
}

/** Whether mail goes in another card than `head`: as its own card, or in a different fold group. */
function needsOtherCard(message: MessageRow, head: MessageRow): boolean {
  return solo(message) || !sameFoldGroup(message, head)
}

/** What the batch's first card can carry. */
function firstFoldable(batch: readonly MessageRow[]): readonly MessageRow[] {
  const head = batch[0]!
  if (solo(head)) {
    return [head]
  }
  const end = nextAfter(batch, 0, (message) => needsOtherCard(message, head))
  return end === batch.length ? batch : batch.slice(0, end)
}

/** Mail a queued card waits for: never past an escalation, so each message is read once however many
 *  handovers it waits through. */
function awaitedWhileQueued(batch: readonly MessageRow[], at: number): readonly MessageRow[] {
  return batch.slice(
    at + 1,
    nextAfter(batch, at, (message) => message.type === 'escalation')
  )
}

/** Mail an FYI waits for: up to the first message that needs action, and never past one that goes in
 *  another card. */
function awaitedBehindFyi(
  batch: readonly MessageRow[],
  at: number,
  head: MessageRow
): readonly MessageRow[] {
  const otherCard = nextAfter(batch, at, (message) => needsOtherCard(message, head))
  const action = nextAfter(batch, at, (message) => !isFyi(message))
  return batch.slice(at + 1, Math.min(otherCard, action + 1))
}

/** A pass's selected mail, in queue order. Each card goes as soon as its first message is ready, as
 *  one card per message did; into a chat that card would start a turn in, it carries the following
 *  messages that are ready too. In `holdMode` (a working chat) every card carries the messages after
 *  it once their guidance is read, as many as fit one card. A card the chat's queue took ends the batch for a mailbox that
 *  folds while working: the rest stays unread until that card is handed over. */
export async function admitStructuredMailBatch<TWaiter extends OrchestrationMessageWaiter>(
  base: StructuredMailCardAdmission<TWaiter>,
  db: OrchestrationDb,
  mailboxHandle: string,
  target: StructuredPointerTarget,
  batch: readonly MessageRow[],
  senderSnapshot: SenderSnapshotResolver,
  /** Whether a send would start a turn now; asked before the first card waits or folds. */
  idle: () => Promise<boolean>,
  /** Whether the chat still owns the mailbox: a takeover leaves the rest to the next pass. */
  owned: () => boolean,
  /** The chat's state as the pass read it, for a batch it can change; false means `holdMode`. */
  { idleNow, attempted }: { idleNow?: boolean; attempted: (message: MessageRow) => void }
): Promise<StructuredMailAdmitStep> {
  const holdMode = idleNow === false
  // A working chat's batch ends with its first card, queued: reads past what it can carry are wasted.
  const { ctx, ready, settled, stop } = startItemReads(
    base,
    db,
    holdMode ? firstFoldable(batch) : batch
  )
  const admissionCache: StructuredMailAdmissionCache = { provenance: new Map() }
  const admit = (members: MessageRow[]) => {
    admissionCache.fitted = undefined
    admissionCache.queued = undefined
    return admitStructuredMailCard(
      ctx,
      db,
      mailboxHandle,
      target,
      members,
      senderSnapshot,
      admissionCache,
      { fitPrefix: holdMode, attempted }
    )
  }
  const queuedEnds = () => foldsWhileWorking(mailboxHandle) && admissionCache.queued === true
  try {
    // One turn of the event loop: reads with nothing to fetch finish; a slow item store does not hold.
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Outside holdMode only the first card can start a turn, so only it folds.
    let first = true
    for (let at = 0; at < batch.length;) {
      const head = batch[at]!
      if (!owned()) {
        return 'next'
      }
      // The first message's own guidance, as its own card would wait for it.
      await ctx.deps.reportItem?.(db, head)
      // Into a chat this card would start a turn in, or a working chat.
      let fold =
        !solo(head) &&
        at + 1 < batch.length &&
        (holdMode || (first && (idleNow ?? (await idle().catch(() => false)))))
      if (fold && holdMode && head.type !== 'escalation') {
        // Its card waits its turn anyway: it waits for the guidance of what may fold.
        await settled(awaitedWhileQueued(batch, at))
      } else if (fold && !holdMode && isFyi(head)) {
        await settled(awaitedBehindFyi(batch, at, head))
        fold = await idle().catch(() => false)
      }
      let end = at + 1
      while (
        fold &&
        end < batch.length &&
        !needsOtherCard(batch[end]!, head) &&
        ready(batch[end]!.id)
      ) {
        end++
      }
      const card = batch.slice(at, end)
      first = false
      let step = await admit(card)
      at += admissionCache.fitted ?? card.length
      if (step === 'split') {
        try {
          for (const message of card) {
            if (!owned()) {
              return 'next'
            }
            step = await admit([message])
            if (step === 'park' || queuedEnds()) {
              break
            }
          }
        } finally {
          admissionCache.split = undefined
        }
      }
      if (step === 'park') {
        return step
      }
      if (queuedEnds()) {
        return 'next'
      }
    }
  } finally {
    stop()
  }
  return 'next'
}
