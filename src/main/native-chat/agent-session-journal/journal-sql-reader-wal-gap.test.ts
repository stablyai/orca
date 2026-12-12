import { mkdtempSync, rmSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { afterEach, expect, it } from 'vitest'
import { JournalSqlReaderWalGap } from './journal-sql-reader-wal-gap'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const step of cleanup.splice(0).toReversed()) {
    step()
  }
})

it('waits until an oversized WAL shrinks, cools down after deadline, retries after cooldown, and resets on shrink', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-reader-wal-gap-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const dbPath = join(root, 'chat.db')
  const walPath = `${dbPath}-wal`
  const gap = new JournalSqlReaderWalGap(dbPath, {
    limitBytes: 1024,
    maxWaitMs: 60,
    stepMs: 5,
    cooldownMs: 80
  })

  // Missing WAL (stat error) -> no wait.
  expect(await gap.wait()).toBe(0)

  // Oversized WAL -> waits until shrunk.
  writeFileSync(walPath, Buffer.alloc(2048))
  let resolved = false
  const waiting = gap.wait().then((ms) => {
    resolved = true
    return ms
  })
  await Promise.resolve()
  expect(resolved).toBe(false)
  truncateSync(walPath, 0)
  expect(await waiting).toBeGreaterThan(0)

  // Still oversized at deadline -> proceeds, and immediate next read skips waiting during cooldown.
  writeFileSync(walPath, Buffer.alloc(2048))
  expect(await gap.wait()).toBeGreaterThanOrEqual(55)
  expect(await gap.wait()).toBe(0)

  // Once cooldown elapses while still oversized, the reader waits again so WAL can recover after an outside pin ends.
  // ast-grep-ignore: test-no-real-time-wait -- proving cooldown expires requires real time to pass
  await setTimeout(90)
  const recoveryWait = gap.wait()
  truncateSync(walPath, 0)
  expect(await recoveryWait).toBeGreaterThan(0)

  // After a shrink, the reader clears cooldown and waits immediately on the next oversize.
  writeFileSync(walPath, Buffer.alloc(2048))
  const nextWait = gap.wait()
  truncateSync(walPath, 0)
  expect(await nextWait).toBeGreaterThan(0)

  // Stat error again -> no wait.
  unlinkSync(walPath)
  expect(await gap.wait()).toBe(0)
})
