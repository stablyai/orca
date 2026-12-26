import { chmod, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { appendVibeLedgerBatch } from './ledger-append'
import { VibeLiveUsage } from './live-usage'
import { scanMistralVibeUsage } from './scanner'

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'retries queued usage after real permission repair and continues later observations',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'vibe-write-recovery-'))
    const home = join(root, 'home')
    await mkdir(home)
    const committed = Promise.withResolvers<void>()
    const usage = new VibeLiveUsage(
      home,
      () => {},
      async (batch) => {
        const heads = await appendVibeLedgerBatch(batch)
        committed.resolve()
        return heads
      },
      () => root
    )
    const record = (inputTokens: number) =>
      usage.record({
        sessionId: 'session',
        turnId: String(inputTokens),
        model: null,
        cwd: null,
        at: Date.UTC(2026, 0, 1),
        counts: { inputTokens, outputTokens: 0, cachedInputTokens: 0 }
      })
    try {
      await chmod(root, 0o500)
      record(3)
      await expect(usage.drain()).rejects.toMatchObject({ code: 'EACCES' })
      await chmod(root, 0o700)
      await committed.promise
      await usage.drain()
      expect(
        (await scanMistralVibeUsage([], [home], undefined, [], root)).sessions[0].totalTokens
      ).toBe(3)
      record(5)
      await usage.drain()
      expect(
        (await scanMistralVibeUsage([], [home], undefined, [], root)).sessions[0].totalTokens
      ).toBe(5)
    } finally {
      await chmod(root, 0o700)
      await usage.dispose()
      await rm(root, { recursive: true, force: true })
    }
  }
)
