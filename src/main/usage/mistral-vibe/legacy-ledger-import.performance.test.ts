import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as Fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openLedgerForScan } from './legacy-ledger-import'
import { vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'
import { scanMistralVibeUsage } from './scanner'

vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof Fs>()
  return { ...fs, lstat: vi.fn(fs.lstat) }
})

// PR #62274 performed a stat for every migrated observation at each five-minute refresh.
it('skips unchanged publications and checks a bounded page when a legacy audit is due', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vibe-legacy-refresh-'))
  const ledger = vibeLiveUsageRoot(root)
  let now = Date.UTC(2026, 6, 1)
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    await mkdir(ledger, { recursive: true })
    const files = Array.from({ length: 600 }, (_, i) => {
      const eventKey = `turn-${i}`
      return { name: `${vibeUsageHash(eventKey)}.json`, eventKey }
    }).sort((a, b) => a.name.localeCompare(b.name))
    const last = files.at(-1)!
    for (let i = 0; i < files.length; i += 40) {
      await Promise.all(
        files
          .slice(i, i + 40)
          .map(({ name }) =>
            writeFile(join(ledger, name), name === last.name ? ' '.repeat(65537) : '{')
          )
      )
    }
    const refresh = async () => {
      vi.mocked(lstat).mockClear()
      const db = await openLedgerForScan(root, root)
      db?.close()
      return vi.mocked(lstat).mock.calls.filter(([path]) => dirname(String(path)) === ledger).length
    }
    expect(await refresh()).toBe(600)
    for (let i = 0; i < 5; i++) {
      now += 300_001
      expect(await refresh()).toBe(0)
    }
    await writeFile(
      join(ledger, last.name),
      JSON.stringify({
        sessionId: 'repaired',
        turnId: 'one',
        eventKey: last.eventKey,
        timestamp: '2026-07-01T12:00:00.000Z',
        model: 'vibe',
        cwd: root,
        inputTokens: 1,
        outputTokens: 0,
        cachedInputTokens: 1,
        reasoningOutputTokens: 0,
        totalTokens: 1
      })
    )
    now += 86_400_000
    expect(await refresh()).toBe(256)
    now += 300_001
    expect(await refresh()).toBe(256)
    now += 300_001
    expect(await refresh()).toBe(88)
    now += 300_001
    expect(await refresh()).toBe(0)
    const report = await scanMistralVibeUsage([], [root], undefined, [], root)
    expect(report.sessions).toMatchObject([
      { sessionId: 'repaired', totalTokens: 1, totalCachedInputTokens: 1, eventCount: 1 }
    ])
  } finally {
    clock.mockRestore()
    await rm(root, { recursive: true, force: true })
  }
})
