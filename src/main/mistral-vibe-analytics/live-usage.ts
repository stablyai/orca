import { chmod, mkdir, open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../filesystem/durable-file-write'
import { LOCAL_READ_OPEN_FLAGS } from '../filesystem/local-file-io/local-regular-file-read'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type { MistralVibeUsageParsedEvent } from './types'
import { readVibeUsageLedgerEntry, vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'

export { vibeLiveUsageRoot } from './live-usage-index'

type Counts = { inputTokens: number; outputTokens: number; cachedInputTokens: number }
const zero: Counts = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }

async function readHead(path: string): Promise<string | undefined> {
  try {
    const handle = await open(path, LOCAL_READ_OPEN_FLAGS | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (stat.isFile() && stat.size === 64) {
        const { buffer, bytesRead } = await handle.read(Buffer.alloc(64), 0, 64, 0)
        const hash = buffer.toString('utf8', 0, bytesRead)
        return /^[a-f0-9]{64}$/.test(hash) ? hash : undefined
      }
    } finally {
      await handle.close()
    }
  } catch {
    // Missing or damaged order evidence starts an independent chain.
  }
  return undefined
}

export class VibeLiveUsage {
  private readonly latest = new Map<string, Counts>()
  private readonly heads = new Map<string, string>()
  private pending: Promise<void> = Promise.resolve()

  constructor(
    private readonly home: string,
    private readonly failed: (error: unknown) => void
  ) {}

  seed(sessionId: string, counts: Counts, source: 'snapshot' | 'rewind' = 'snapshot'): void {
    const previous = source === 'rewind' ? zero : (this.latest.get(sessionId) ?? zero)
    this.latest.set(sessionId, {
      inputTokens: Math.max(previous.inputTokens, counts.inputTokens),
      outputTokens: Math.max(previous.outputTokens, counts.outputTokens),
      cachedInputTokens: Math.max(previous.cachedInputTokens, counts.cachedInputTokens)
    })
  }

  record(input: {
    sessionId: string
    turnId: string
    model: string | null
    cwd: string | null
    at: number
    counts: Counts
  }): void {
    const previous = this.latest.get(input.sessionId) ?? zero
    if (
      input.counts.inputTokens < previous.inputTokens ||
      input.counts.outputTokens < previous.outputTokens
    ) {
      return
    }
    this.latest.set(input.sessionId, input.counts)
    const inputTokens = Math.max(0, input.counts.inputTokens - previous.inputTokens)
    const outputTokens = Math.max(0, input.counts.outputTokens - previous.outputTokens)
    if (inputTokens + outputTokens === 0) {
      return
    }
    const cachedInputTokens = Math.min(
      inputTokens,
      Math.max(0, input.counts.cachedInputTokens - previous.cachedInputTokens)
    )
    // Cumulative counters identify a billing observation across reconnects and repeated snapshots.
    const eventKey = `${input.sessionId}:${input.turnId}:${input.counts.inputTokens}:${input.counts.outputTokens}`
    const event: MistralVibeUsageParsedEvent = {
      sessionId: input.sessionId,
      turnId: input.turnId,
      eventKey,
      timestamp: new Date(input.at).toISOString(),
      cwd: input.cwd,
      model: input.model,
      previousCounts: previous,
      inputTokens,
      outputTokens,
      cachedInputTokens,
      reasoningOutputTokens: 0,
      totalTokens: inputTokens + outputTokens
    }
    this.pending = this.pending.then(() => this.writeEvent(event)).catch(this.failed)
  }

  private async writeEvent(event: MistralVibeUsageParsedEvent): Promise<void> {
    const root = vibeLiveUsageRoot(this.home)
    await mkdir(root, { recursive: true, mode: 0o700 })
    if (process.platform !== 'win32') {
      await chmod(root, 0o700)
    }
    const key = vibeUsageHash(event.eventKey)
    const name = `${key}.json`
    const file = join(root, name)
    // A replay must keep the original observation and its causal position.
    try {
      if ((await readVibeUsageLedgerEntry(file, name))?.event) {
        return
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
    }
    const headFile = join(root, `${vibeUsageHash(event.sessionId)}.head`)
    const previous = this.heads.get(event.sessionId) ?? (await readHead(headFile))
    if (previous !== key) {
      event.previousEventHash = previous
    }
    await writeFileDurable(durableWriteTempPath(file), file, JSON.stringify(event), 0o600)
    this.heads.set(event.sessionId, key)
    await writeFileDurable(durableWriteTempPath(headFile), headFile, key, 0o600)
  }

  async drain(): Promise<void> {
    await this.pending
  }
}
