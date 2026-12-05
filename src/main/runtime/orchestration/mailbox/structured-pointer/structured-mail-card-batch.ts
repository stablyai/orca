import type { MessageRow } from '../../db/orchestration-records'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { SenderSnapshotResolver } from '../senders/agent-message-sender'
import type { OrchestrationMessageWaiter } from '../terminal-pointer/mailbox-pointer-eligibility'
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/bot-item-mail-sender'
import { botItemMailImageBlocks } from '../structured-mail/bot-item-mail-images'
import { isFyi } from '../structured-mail/structured-mail-coalesce'
import type { StructuredMailAdmissionCache } from './structured-mail-admission-cache'
import type { StructuredPointerTarget } from './structured-mailbox-pointer-delivery'
import {
  admitStructuredMailCard,
  type StructuredMailAdmitStep,
  type StructuredMailCardAdmission
} from './structured-mail-card-admission'
import { startItemReads } from './structured-mail-report-items'

/** Item mail and mail with images go as their own card, as the chat shows them. */
function solo(message: MessageRow): boolean {
  return message.from_handle === BOT_ITEM_MAIL_SENDER || botItemMailImageBlocks(message).length > 0
}

/** A pass's selected mail, oldest first. Each card goes as soon as its first message is ready, as
 *  one card per message did; into a chat that card would start a turn in, it carries the following
 *  messages that are ready too. A working or held chat gets one card per message, as before: a
 *  working chat takes each in at its next step, and a held chat's cards keep their queue places. */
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
  onOffer?: (members: readonly MessageRow[]) => void
): Promise<StructuredMailAdmitStep> {
  const { ctx, ready, settled, stop } = startItemReads(base, db, batch)
  const admissionCache: StructuredMailAdmissionCache = { provenance: new Map() }
  const restored = (message: MessageRow) => message.sequence <= db.restoredMailThrough
  const admit = (members: MessageRow[]) => {
    onOffer?.(members)
    return admitStructuredMailCard(
      ctx,
      db,
      mailboxHandle,
      target,
      members,
      senderSnapshot,
      admissionCache
    )
  }
  try {
    // One turn of the event loop: reads with nothing to fetch finish; a slow item store does not hold.
    await new Promise<void>((resolve) => setImmediate(resolve))
    // Only the first card can start a turn: the cards after it go one per message.
    let first = true
    for (let at = 0; at < batch.length;) {
      const head = batch[at]!
      if (!owned()) {
        return 'next'
      }
      // The first message's own guidance, as its own card would wait for it.
      await ctx.deps.reportItem?.(db, head)
      // Only into a chat this card would start a turn in; a working chat never waits to fold.
      const sameEligibility = (message: MessageRow) => restored(message) === restored(head)
      let fold =
        first &&
        !solo(head) &&
        at + 1 < batch.length &&
        sameEligibility(batch[at + 1]!) &&
        (await idle().catch(() => false))
      if (fold && isFyi(head)) {
        // Behind an FYI, wait for the guidance of what may fold: up to the first message that needs
        // action, and never past one that goes as its own card.
        const solos = batch.findIndex(
          (message, index) => index > at && (solo(message) || !sameEligibility(message))
        )
        const action = batch.findIndex((message, index) => index > at && !isFyi(message))
        const through = Math.min(
          solos === -1 ? batch.length : solos,
          action === -1 ? batch.length : action + 1
        )
        await settled(batch.slice(at + 1, through))
        fold = await idle().catch(() => false)
      }
      let end = at + 1
      // Mail already offered whole is only pointed at: it folds with its own kind.
      const offered = (message: MessageRow) => message.whole_offer_operation_id != null
      while (
        fold &&
        end < batch.length &&
        !solo(batch[end]!) &&
        sameEligibility(batch[end]!) &&
        offered(batch[end]!) === offered(head) &&
        ready(batch[end]!.id)
      ) {
        end++
      }
      const card = batch.slice(at, end)
      first = false
      at += card.length
      let step = await admit(card)
      if (step === 'split') {
        try {
          for (const message of card) {
            if (!owned()) {
              return 'next'
            }
            step = await admit([message])
            if (step === 'park' || step === 'park-restored') {
              break
            }
          }
        } finally {
          admissionCache.split = undefined
        }
      }
      if (step === 'park' || step === 'park-restored') {
        return step
      }
    }
  } finally {
    stop()
  }
  return 'next'
}
