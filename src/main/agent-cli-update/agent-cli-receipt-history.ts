import { AgentCliAutoRunParams } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeDurableSecureJsonFile } from '../../shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { Receipt } from './agent-cli-auto-update-attempts'

const detail = lazyZodSchema(() =>
  z.strictObject({
    previousVersion: AgentCliAutoRunParams.shape.targetVersion,
    failure: z.enum(['verification', 'install']).optional()
  })
)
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

  current = () => this.root === getProfileUserDataPath()

  async persist(write: () => Promise<Receipt | boolean>) {
    for (let delay = 1000; ; delay = Math.min(delay * 2, 60000)) {
      if (await write().catch(() => false)) {
        return
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay).unref())
    }
  }

  scheduled(targetVersion: string): Receipt {
    const requestId = randomUUID()
    return { agent: 'claude', requestId, targetVersion, retryUsed: false, outcome: 'pending' }
  }

  read = () => this.snapshot ?? Promise.reject(new Error('CLI receipts unavailable'))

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
