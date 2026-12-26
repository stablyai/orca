import { notifyAgentCliUpdateFinished } from './agent-cli-update-events'
import { AgentCliAutoRunParams } from '../../shared/rpc-contract/host-management/agent-cli-update-params'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { writeDurableSecureJsonFile } from '../../shared/secure-storage/secure-file-async-write'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { type Receipt, readReceipt } from './agent-cli-auto-update-attempts'

const detail = lazyZodSchema(() =>
  z.strictObject({
    previousVersion: AgentCliAutoRunParams.shape.targetVersion,
    failure: z.enum(['verification', 'install']).optional()
  })
)
type Detail = z.infer<typeof detail>

export const supportsRetry = (agent: Receipt['agent']) =>
  agent === 'claude' || agent === 'omp' || agent === 'copilot'

const retryable = (r: Receipt) =>
  supportsRetry(r.agent) && r.outcome === 'failed' && !r.retryOfRequestId && !r.retryUsed

function project(rows: Receipt[], details: Map<string, Detail>) {
  const pending = rows.filter((r) => r.outcome === 'pending')
  const parents = new Set(pending.map((r) => r.retryOfRequestId))
  const receipts = rows.map(({ installKey: _install, attemptedAt: _time, ...row }) => ({
    ...row,
    retryable: retryable(row) && !parents.has(row.requestId),
    pendingRetry: parents.has(row.requestId),
    ...details.get(row.requestId)
  }))
  return { receipts, token: createHash('sha256').update(JSON.stringify(receipts)).digest('hex') }
}

export class ReceiptHistory {
  readonly root = getProfileUserDataPath()
  private readonly path = join(this.root, 'agent-cli-auto-update-details.json')
  private details = new Map<string, Detail>()
  snapshot?: ReturnType<typeof project>
  read = () => this.snapshot ?? Promise.reject(new Error('CLI receipts unavailable'))
  current = () => this.root === getProfileUserDataPath()
  resume?: () => Promise<void>
  async persist(write: () => Promise<Receipt | false>, lazy = false): Promise<void> {
    const failed = new Error('CLI settlement failed')
    for (const delay of lazy ? [0] : [1000, 2000, 4000, 0]) {
      const saved = await write().catch(() => undefined)
      if (saved !== undefined) {
        this.resume = undefined
        return saved ? notifyAgentCliUpdateFinished(saved.agent) : Promise.reject(failed)
      }
      if (!delay) {
        let flight: Promise<void> | undefined
        this.resume = () => (flight ??= this.persist(write, true))
        break
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay).unref())
    }
    throw failed
  }

  async requestedAgent({ agent, retryOfRequestId, targetVersion }: Receipt) {
    if (agent === 'claude') {
      return agent
    }
    if (!supportsRetry(agent) || !retryOfRequestId) {
      return
    }
    const parent = await readReceipt(retryOfRequestId, false, this.root)
    return parent?.agent === agent && parent.targetVersion === targetVersion && retryable(parent)
      ? agent
      : undefined
  }

  scheduled(targetVersion: string, agent: Receipt['agent'] = 'claude'): Receipt {
    const requestId = randomUUID()
    return { agent, requestId, targetVersion, retryUsed: false, outcome: 'deferred' }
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
