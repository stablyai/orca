import { providerOwnerPidAbsent } from '../../provider-process/provider-process-row-read'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { RexPrivateJournal } from './rex-private-journal'
import { acquireRexRecoveryClaim } from './rex-recovery-claim'
import type { RexSessionRecord } from './rex-session-record'

const retirementSchema = lazyZodSchema(() =>
  z.strictObject({
    version: z.literal(1),
    incarnationId: z.uuid(),
    ownerPid: z.number().int().positive().optional(),
    attempt: z.uuid().optional(),
    kind: z.literal('natural-exit').optional(),
    identities: z
      .array(
        z.object({
          pid: z.number().int().positive(),
          startedAt: z.string().min(1).max(128)
        })
      )
      .max(128)
  })
)
export type RexRetirement = z.infer<typeof retirementSchema>
/** Unknown close outcomes must survive app restarts, and must never authorize another launch. */
export class RexRetirementJournal {
  private readonly journal: RexPrivateJournal
  private readonly recovery: RexPrivateJournal
  private readonly released: RexPrivateJournal
  constructor(directory: string) {
    this.journal = new RexPrivateJournal(join(directory, 'retirements'))
    this.recovery = new RexPrivateJournal(join(directory, 'retirement-recovery'))
    this.released = new RexPrivateJournal(join(directory, 'retirement-released'))
  }

  private key(record: RexSessionRecord): string {
    return `retire-${record.incarnationId}.json`
  }

  async read(record: RexSessionRecord): Promise<RexRetirement | null> {
    const pending = await this.journal.read(this.key(record), retirementSchema.parse)
    if (pending && pending.incarnationId !== record.incarnationId) {
      throw new Error('Rex retirement identity mismatch')
    }
    return pending
  }

  async reserve(
    record: RexSessionRecord,
    identities: RexRetirement['identities'],
    kind?: 'natural-exit'
  ): Promise<RexRetirement> {
    const pending = retirementSchema.parse({
      version: 1,
      incarnationId: record.incarnationId,
      ownerPid: process.pid,
      attempt: randomUUID(),
      identities,
      ...(kind ? { kind } : {})
    })
    if (!(await this.journal.publish(this.key(record), pending))) {
      throw new Error('Rex termination already dispatched or unknown')
    }
    return pending
  }

  private releaseKey(pending: RexRetirement): string {
    return `released-${pending.attempt}.json`
  }

  /** Publish only after the owning operation has finished all close and cleanup work. */
  async releaseAttempt(record: RexSessionRecord, pending: RexRetirement): Promise<void> {
    if (!pending.attempt || pending.ownerPid !== process.pid) {
      throw new Error('Rex retirement release owner mismatch')
    }
    const current = await this.read(record)
    if (current?.attempt !== pending.attempt) {
      return
    }
    await this.released.publish(this.releaseKey(pending), { attempt: pending.attempt })
  }

  private async recoverable(pending: RexRetirement): Promise<boolean> {
    if (!pending.ownerPid) {
      return false
    }
    if (providerOwnerPidAbsent(pending.ownerPid)) {
      return true
    }
    if (!pending.attempt) {
      return false
    }
    const released = await this.released.read(this.releaseKey(pending), (value) =>
      z.strictObject({ attempt: z.uuid() }).parse(value)
    )
    return released?.attempt === pending.attempt
  }

  /** Recover only after absence or durable attempt release. Never dispatch a close. */
  async recover(
    record: RexSessionRecord,
    settle: (pending: RexRetirement) => Promise<boolean>
  ): Promise<boolean> {
    const pending = await this.read(record)
    if (!pending || !(await this.recoverable(pending))) {
      return false
    }
    const key = this.key(record)
    const release = await acquireRexRecoveryClaim(this.recovery, key)
    if (!release) {
      return false
    }
    let settled = false
    try {
      const current = await this.read(record)
      if (
        !current ||
        current.kind !== pending.kind ||
        current.ownerPid !== pending.ownerPid ||
        current.attempt !== pending.attempt ||
        !(await this.recoverable(current))
      ) {
        return false
      }
      settled = await settle(current)
      // Only remove predecessors after the authoritative retirement is absent.
      return settled
    } finally {
      const removed =
        settled &&
        (await this.read(record).then(
          (record) => record === null,
          () => false
        ))
      await release(removed)
    }
  }

  async assertAvailable(record: RexSessionRecord): Promise<void> {
    if (await this.read(record)) {
      throw new Error('Rex termination outcome unknown')
    }
  }

  async remove(record: RexSessionRecord): Promise<void> {
    const pending = await this.read(record)
    await this.journal.remove(this.key(record))
    if (pending?.attempt) {
      await this.released.remove(this.releaseKey(pending)).catch(() => undefined)
    }
  }
}
