import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { AtomicSnapshotWriter } from '../../../persistence/atomic-snapshot-writer'

// Only outstanding Retry-After deadlines survive a process. Never persist a positive reading.
async function loadDeadlines(path: string) {
  const deadlines = new Map<string, number>()
  const file = await open(path, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return undefined
  })
  if (!file) {
    return deadlines
  }
  try {
    if ((await file.stat()).size > 65536) {
      throw new Error('Invalid usage backoff')
    }
    const rows: unknown = JSON.parse(await file.readFile('utf8'))
    if (!Array.isArray(rows) || rows.length > 256) {
      throw new Error('Invalid usage backoff')
    }
    for (const row of rows) {
      if (
        !Array.isArray(row) ||
        typeof row[0] !== 'string' ||
        !/^[a-f0-9]{64}$/.test(row[0]) ||
        !Number.isSafeInteger(row[1]) ||
        deadlines.has(row[0])
      ) {
        throw new Error('Invalid usage backoff')
      }
      if (row[1] > Date.now()) {
        deadlines.set(row[0], row[1])
      }
    }
    return deadlines
  } finally {
    await file.close()
  }
}

class Backoffs {
  private readonly writer: AtomicSnapshotWriter
  private readonly deadlines = new Map<string, number>()
  private ready?: boolean
  readonly loaded: Promise<void>

  constructor(readonly root: string) {
    const path = join(root, 'codex-allowance-backoff.json')
    this.writer = new AtomicSnapshotWriter(() => path, { fileMode: 0o600 })
    this.loaded = loadDeadlines(path).then(
      (deadlines) => {
        for (const [key, until] of deadlines) {
          this.deadlines.set(key, Math.max(until, this.deadlines.get(key) ?? 0))
        }
        this.ready = this.deadlines.size <= 256
      },
      () => {
        this.ready = false
      }
    )
  }

  read(subject: string) {
    return this.ready ? (this.deadlines.get(subject) ?? 0) : Infinity
  }

  async extend(subject: string, until: number) {
    if (this.ready === false) {
      return
    }
    const deadlines = this.deadlines
    const extended = until > (deadlines.get(subject) ?? 0)
    if (extended) {
      const now = Date.now()
      for (const [key, at] of deadlines) {
        if (at <= now) {
          deadlines.delete(key)
        }
      }
      // Publish before any await so even an already admitted turn sees the hold.
      deadlines.set(subject, until)
    }
    await this.loaded
    if (!this.ready || deadlines.size > 256) {
      this.ready = false
      return
    }
    try {
      await (extended
        ? this.writer.write(() => JSON.stringify([...deadlines]))
        : this.writer.waitForPendingWrite())
    } catch {
      this.ready = false
    }
  }
}

let current: Backoffs | undefined
export function allowanceBackoffs() {
  const root = getAppEnvironment().getPath('userData')
  if (current?.root !== root) {
    current = new Backoffs(root)
  }
  return current
}
