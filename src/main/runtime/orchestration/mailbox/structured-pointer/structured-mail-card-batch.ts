import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { parseBotItemMailOwner } from '../../../../../shared/bots/bot-item-owner'
import { botItemMailImageBlocks } from '../structured-mail/bot-item-mail-images'
import { foldsWhileWorking, isFyi, isPassive } from '../structured-mail/structured-mail-coalesce'
import type { StructuredMailAdmissionCache } from './structured-mail-admission-cache'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import type { StructuredMailCardOptions } from './structured-mailbox-pointer-host-contract'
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
  if (offered(a) !== offered(b) || aItem !== bItem) {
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

/** What the batch's first card can carry: up to the first message that goes as its own card or is
 *  of a different fold group. */
function firstFoldable(batch: readonly MessageRow[]): readonly MessageRow[] {
  const head = batch[0]!
  if (solo(head)) {
    return [head]
  }
  const end = batch.findIndex(
    (message, index) => index > 0 && (solo(message) || !sameFoldGroup(message, head))
  )
  return end === -1 ? batch : batch.slice(0, end)
}

/** A pass's selected mail, oldest first. Each card goes as soon as its first message is ready, as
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
  {
    idleNow,
    ...cardOptions
  }: Omit<StructuredMailCardOptions, 'fitPrefix'> & {
    idleNow?: boolean
    attempted: (message: MessageRow) => void
  }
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
      { ...cardOptions, fitPrefix: holdMode }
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
        // Its card waits its turn anyway: it waits for the guidance of what may fold, never past an
        // escalation, so each message is read once however many handovers it waits through.
        const urgent = batch.findIndex(
          (message, index) => index > at && message.type === 'escalation'
        )
        await settled(batch.slice(at + 1, urgent === -1 ? batch.length : urgent))
      } else if (fold && !holdMode && (isPassive(head) || isFyi(head))) {
        // Behind passive or FYI mail, wait for the guidance of what may fold: up to the first
        // message that needs action, and never past one that goes in another card.
        const boundary = batch.findIndex(
          (message, index) => index > at && (solo(message) || !sameFoldGroup(message, head))
        )
        const action = batch.findIndex(
          (message, index) => index > at && !isPassive(message) && !isFyi(message)
        )
        const through = Math.min(
          boundary === -1 ? batch.length : boundary,
          action === -1 ? batch.length : action + 1
        )
        await settled(batch.slice(at + 1, through))
        fold = await idle().catch(() => false)
      }
      let end = at + 1
      while (
        fold &&
        end < batch.length &&
        !solo(batch[end]!) &&
        sameFoldGroup(batch[end]!, head) &&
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
