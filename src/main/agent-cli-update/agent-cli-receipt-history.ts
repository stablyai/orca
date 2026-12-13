import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeDurableSecureJsonFile } from '../../shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { Receipt } from './agent-cli-auto-update-attempts'

const detail = z.strictObject({
  previousVersion: z
    .string()
    .max(64)
    .regex(/^\d+\.\d+\.\d+$/),
  failure: z.enum(['verification', 'install']).optional()
})
type Detail = z.infer<typeof detail>

function project(rows: Receipt[], details: Map<string, Detail>) {
  const pending = new Set(
    rows.filter((r) => r.outcome === 'pending').map((r) => r.retryOfRequestId)
  )
  const receipts = rows.map(({ installKey: _install, attemptedAt: _time, ...row }) => ({
    ...row,
    retryable:
      row.outcome === 'failed' &&
      !row.retryOfRequestId &&
      !row.retryUsed &&
      !pending.has(row.requestId),
    pendingRetry: pending.has(row.requestId),
    ...details.get(row.requestId)
  }))
  return { receipts, token: createHash('sha256').update(JSON.stringify(receipts)).digest('hex') }
}

export class ReceiptHistory {
  readonly root = getProfileUserDataPath()
  private readonly path = join(this.root, 'agent-cli-auto-update-details.json')
  private details = new Map<string, Detail>()
  snapshot?: ReturnType<typeof project>

  current() {
    return getProfileUserDataPath() === this.root
  }

  scheduled(targetVersion: string): Receipt {
    const requestId = randomUUID()
    return { agent: 'claude', requestId, targetVersion, retryUsed: false, outcome: 'pending' }
  }

  read() {
    if (!this.snapshot) {
      throw new Error('CLI receipts unavailable')
    }
    return this.snapshot
  }

  async recover(rows: Receipt[]) {
    try {
      const schema = z.array(z.tuple([z.string().max(128), detail])).max(128)
      this.details = new Map(schema.parse(JSON.parse(await readFile(this.path, 'utf8'))))
    } catch {
      // Display hints are optional, never evidence of an attempt.
    }
    await this.publish(rows)
  }

  async publish(rows: Receipt[], completed?: { requestId: string; info: Detail }) {
    if (completed && detail.safeParse(completed.info).success) {
      this.details.set(completed.requestId, completed.info)
    }
    const ids = new Set(rows.map((r) => r.requestId))
    const size = this.details.size
    this.details = new Map([...this.details].filter(([id]) => ids.has(id)))
    this.snapshot = project(rows, this.details)
    if (completed || size !== this.details.size) {
      await writeDurableSecureJsonFile(this.path, [...this.details]).catch(() => false)
    }
  }
}
