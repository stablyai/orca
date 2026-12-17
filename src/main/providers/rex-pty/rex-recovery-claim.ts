import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { providerOwnerPidAbsent } from '../../provider-process/provider-process-row-read'
import type { RexPrivateJournal } from './rex-private-journal'

const ownerSchema = lazyZodSchema(() =>
  z.strictObject({ ownerPid: z.number().int().positive(), token: z.uuid().optional() })
)
type Owner = z.infer<typeof ownerSchema>
type Claim = { key: string; owner: Owner }

function successor(claim: Claim): string {
  // Bind takeover to the exact predecessor, never to a reusable path or PID alone.
  // Tokenless legacy claims use the original key and PID; they are never republished by this code.
  return 'claim-'.concat(
    createHash('sha256')
      .update(JSON.stringify([claim.key, claim.owner.ownerPid, claim.owner.token]))
      .digest('hex'),
    '.json'
  )
}

/** Normal release removes only this owner's claim. Dead predecessors are immutable
 * until the protected record is settled. A delayed contender must recheck the
 * entire predecessor chain after publication, so a reused slot cannot admit it.
 * PID reuse remains conservative: a present PID is never considered dead.
 */
export async function acquireRexRecoveryClaim(
  journal: RexPrivateJournal,
  key: string
): Promise<((settled: boolean) => Promise<void>) | null> {
  const predecessors: Claim[] = []
  let name = key
  // Bound damage from corrupt journals or repeated recovery-process crashes.
  for (let depth = 0; depth < 32; depth++) {
    const prior = await journal.read(name, ownerSchema.parse)
    if (prior) {
      if (!providerOwnerPidAbsent(prior.ownerPid)) {
        return null
      }
      const claim = { key: name, owner: prior }
      predecessors.push(claim)
      name = successor(claim)
      continue
    }
    const owner = { ownerPid: process.pid, token: randomUUID() }
    if (!(await journal.publish(name, owner))) {
      return null
    }
    let admitted = false
    try {
      for (const predecessor of predecessors) {
        const current = await journal.read(predecessor.key, ownerSchema.parse)
        if (
          current?.ownerPid !== predecessor.owner.ownerPid ||
          current.token !== predecessor.owner.token
        ) {
          return null
        }
      }
      admitted = true
      let released = false
      return async (settled) => {
        if (released) {
          return
        }
        released = true
        // The caller must have durably removed the protected record before
        // clearing dead predecessors. Late claimants then fail its identity recheck.
        await journal.remove(name, ...(settled ? predecessors.map((p) => p.key) : []))
      }
    } finally {
      if (!admitted) {
        await journal.remove(name)
      }
    }
  }
  throw new Error('Rex recovery claim depth exceeded')
}
