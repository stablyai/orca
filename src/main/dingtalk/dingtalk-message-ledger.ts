import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { AtomicSnapshotWriter } from '../persistence/atomic-snapshot-writer'

export const DINGTALK_MESSAGE_TTL_MS = 7 * 24 * 60 * 60 * 1_000

export function dingTalkReceiptKey(...parts: string[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

export class DingTalkMessageLedger {
  private records?: Map<string, number>
  private tail = Promise.resolve()
  private readonly writer: AtomicSnapshotWriter

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now
  ) {
    this.writer = new AtomicSnapshotWriter(() => path, { fileMode: 0o600, directoryMode: 0o700 })
  }

  claim(key: string, ttl = DINGTALK_MESSAGE_TTL_MS): Promise<boolean> {
    return this.mutate(key, ttl, (exists) => !exists)
  }

  contains(key: string): Promise<boolean> {
    return this.mutate(key, 0, (exists) => exists)
  }

  private mutate(key: string, ttl: number, result: (exists: boolean) => boolean): Promise<boolean> {
    const done = this.tail.then(async () => {
      const map = (this.records ??= await this.load())
      const now = this.now()
      for (const [id, expiry] of map) {
        if (expiry <= now) {
          map.delete(id)
        }
      }
      const found = map.has(key)
      if (!found && ttl > 0) {
        map.set(key, now + ttl)
        try {
          await this.writer.write(() => JSON.stringify(Object.fromEntries(map)))
        } catch (error) {
          map.delete(key)
          throw error
        }
      }
      return result(found)
    })
    this.tail = done.then(
      () => undefined,
      () => undefined
    )
    return done
  }

  private async load(): Promise<Map<string, number>> {
    try {
      const raw: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new Error('dingtalk_ledger_unreadable')
      }
      const entries = Object.entries(raw).filter(
        (entry): entry is [string, number] =>
          /^[a-f0-9]{64}$/.test(entry[0]) &&
          typeof entry[1] === 'number' &&
          Number.isFinite(entry[1])
      )
      return new Map(entries)
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return new Map()
      }
      throw new Error('dingtalk_ledger_unreadable')
    }
  }
}
