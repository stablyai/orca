import { randomUUID } from 'node:crypto'
import { mkdir, open, readdir, readFile, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'

const delivery = lazyZodSchema(() =>
  z.object({
    runId: z.uuid(),
    leaseId: z.uuid(),
    sessionId: z.string(),
    operationId: z.string(),
    fingerprint: z.string(),
    observed: z
      .object({ sessionId: z.string(), clientMessageId: z.string(), fingerprint: z.string() })
      .optional(),
    receipt: z
      .discriminatedUnion('status', [
        z.object({
          status: z.literal('succeeded'),
          text: z.string(),
          leaseId: z.uuid(),
          resultId: z.uuid()
        }),
        z.object({
          status: z.literal('failed'),
          reason: z.string(),
          leaseId: z.uuid(),
          resultId: z.uuid()
        })
      ])
      .optional()
  })
)
export type Delivery = z.infer<typeof delivery>
export type Receipt = NonNullable<Delivery['receipt']>
export type Answer = { status: 'succeeded'; text: string } | { status: 'failed'; reason: string }

export class TeamLedger {
  private readonly root: string
  constructor(root: string) {
    this.root = root
  }
  async session(key: string, create: (id: string) => Promise<string>) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
    const file = join(this.root, 'sessions', Buffer.from(digest).toString('hex'))
    try {
      return z.uuid().parse(await readFile(file, 'utf8'))
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        throw error
      }
    }
    // Only one lease per session key can be active on the server.
    const session = z.uuid().parse(await create(randomUUID()))
    await mkdir(join(this.root, 'sessions'), { recursive: true, mode: 0o700 })
    await writeFileDurable(durableWriteTempPath(file), file, session, 0o600)
    return session
  }
  private file(runId: string) {
    return join(this.root, 'pending', `${z.uuid().parse(runId)}.json`)
  }
  async reserve(record: Delivery) {
    await mkdir(join(this.root, 'pending'), { recursive: true, mode: 0o700 })
    // A second delivery must never overwrite a pending operation, even across restarts.
    const reservation = await open(this.file(record.runId), 'wx', 0o600)
    await reservation.close()
    await this.update(record)
  }
  async update(record: Delivery) {
    const file = this.file(record.runId)
    await writeFileDurable(
      durableWriteTempPath(file),
      file,
      JSON.stringify(delivery.parse(record)),
      0o600
    )
  }
  async get(runId: string): Promise<Delivery> {
    const record = delivery.parse(JSON.parse(await readFile(this.file(runId), 'utf8')))
    if (record.runId !== runId) {
      throw new Error('Unexpected delivery record')
    }
    return record
  }
  async pending() {
    const path = join(this.root, 'pending')
    await mkdir(path, { recursive: true, mode: 0o700 })
    const records: Delivery[] = []
    for (const name of await readdir(path)) {
      if (!name.endsWith('.json')) {
        continue
      }
      try {
        records.push(await this.get(name.slice(0, -5)))
      } catch {
        // An incomplete reservation stays fenced for manual review.
        console.warn('[team] unreadable delivery, verify locally', name)
      }
    }
    return records
  }
  async closeRun(runId: string) {
    await unlink(this.file(runId))
  }
}
