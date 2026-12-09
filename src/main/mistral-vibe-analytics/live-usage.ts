import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { AtomicSnapshotWriter } from '../persistence/atomic-snapshot-writer'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import type { MistralVibeUsageParsedEvent } from './types'

const count = () => z.number().int().safe().nonnegative()
const eventSchema = lazyZodSchema(() =>
  z.object({
    sessionId: z.string().min(1),
    turnId: z.string().min(1),
    eventKey: z.string().min(1),
    timestamp: z.iso.datetime(),
    cwd: z.string().nullable(),
    model: z.string().nullable(),
    inputTokens: count(),
    outputTokens: count(),
    cachedInputTokens: count(),
    reasoningOutputTokens: count(),
    totalTokens: count()
  })
)
type Counts = { inputTokens: number; outputTokens: number; cachedInputTokens: number }
const zero: Counts = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0 }
export const vibeLiveUsageRoot = (home: string): string => join(home, 'orca-usage', 'v1')

export class VibeLiveUsage {
  private readonly latest = new Map<string, Counts>()
  private pending: Promise<void> = Promise.resolve()

  constructor(
    private readonly home: string,
    private readonly failed: (error: unknown) => void
  ) {}

  seed(sessionId: string, counts: Counts): void {
    const previous = this.latest.get(sessionId) ?? zero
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
      inputTokens,
      outputTokens,
      cachedInputTokens,
      reasoningOutputTokens: 0,
      totalTokens: inputTokens + outputTokens
    }
    const key = createHash('sha256').update(eventKey).digest('hex')
    const writer = new AtomicSnapshotWriter(
      () => join(vibeLiveUsageRoot(this.home), `${key}.json`),
      { fileMode: 0o600, directoryMode: 0o700 }
    )
    const writing = writer.write(() => JSON.stringify(event)).catch(this.failed)
    this.pending = Promise.all([this.pending, writing]).then(() => {})
  }

  async drain(): Promise<void> {
    await this.pending
  }
}

export async function readVibeLiveUsage(home: string): Promise<MistralVibeUsageParsedEvent[]> {
  const root = vibeLiveUsageRoot(home)
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  }
  const events: MistralVibeUsageParsedEvent[] = []
  for (const name of names) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) {
      continue
    }
    try {
      const event = eventSchema.safeParse(JSON.parse(await readFile(join(root, name), 'utf8')))
      if (event.success) {
        events.push(event.data)
      }
    } catch (error) {
      if (
        !(error instanceof SyntaxError) &&
        !(error instanceof Error && 'code' in error && error.code === 'ENOENT')
      ) {
        throw error
      }
    }
  }
  return events
}
