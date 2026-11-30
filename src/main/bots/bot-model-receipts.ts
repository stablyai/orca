// A bot model set's receipt, kept by the host in the durable mutation ledger (as connector
// deliveries are), so a restore can only undo a set this host made, never values a caller wrote.
import { randomUUID } from 'node:crypto'
import { BotModelReceiptSchema, type BotModelReceipt } from '../../shared/bots/bot-model-change'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { hashCanonical } from '../runtime/rpc/orchestration/mutations/orchestration-mutation-receipt'
import { InvalidArgumentError } from '../runtime/rpc/core'

type ReceiptDb = OrchestrationDb

const CALLER_FINGERPRINT = 'bot-model'
/** Sets still writing: their receipt is not final, so a restore waits for them to finish. */
const writing = new Set<string>()
const METHOD = 'bots.model.set'

/** Started before any write and saved again as each one lands, so whatever cuts a set off, its
 *  receipt holds exactly the writes that landed. `id` is the caller's, so it holds it from the start. */
export function beginBotModelReceipt(
  db: ReceiptDb,
  id: string = randomUUID(),
  receipt: BotModelReceipt
): {
  id: string
  checkpoint: (receipt: BotModelReceipt) => void
  complete: (receipt: BotModelReceipt) => void
} {
  const identity = {
    callerFingerprint: CALLER_FINGERPRINT,
    requestId: id,
    method: METHOD,
    payloadHash: hashCanonical({ botId: receipt.botId, id })
  }
  if (db.beginMutationReceipt(identity).disposition !== 'started') {
    throw new InvalidArgumentError(
      `Receipt ${id} is already in use; leave --receipt out or pick another.`
    )
  }
  const save = (next: BotModelReceipt) =>
    db.checkpointPendingMutationReceipt({ ...identity, receipt: JSON.stringify(next) })
  try {
    save(receipt)
  } catch (error) {
    db.discardPendingMutationReceipt(CALLER_FINGERPRINT, id)
    throw error
  }
  writing.add(id)
  return {
    id,
    checkpoint: save,
    complete: (next) => {
      writing.delete(id)
      db.completeMutationReceipt({ ...identity, receipt: JSON.stringify(next) })
    }
  }
}

/** The receipt a set on this host kept under `id`; null once the ledger has let it go. */
export function readBotModelReceipt(db: ReceiptDb, id: string): BotModelReceipt | null {
  if (writing.has(id)) {
    throw new InvalidArgumentError(
      `Model change ${id} is still being made; restore it once it ends.`
    )
  }
  const row = db.getMutationReceipt(CALLER_FINGERPRINT, id)
  if (!row || row.method !== METHOD || !row.receipt) {
    return null
  }
  try {
    const parsed = BotModelReceiptSchema.safeParse(JSON.parse(row.receipt))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
