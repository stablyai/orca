import { mkdtempSync, rmSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { JournalSqlReaderWalGap } from './journal-sql-reader-wal-gap'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const step of cleanup.splice(0).toReversed()) {
    step()
  }
})

it('waits until an oversized WAL shrinks, backs off once after deadline, and resumes after shrink', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-reader-wal-gap-'))
  cleanup.push(() => rmSync(root, { recursive: true }))
  const dbPath = join(root, 'chat.db')
  const walPath = `${dbPath}-wal`
  const gap = new JournalSqlReaderWalGap(dbPath, { limitBytes: 1024, maxWaitMs: 80, stepMs: 5 })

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

  // Still oversized at deadline -> proceeds, and the next read does not wait (starved).
  writeFileSync(walPath, Buffer.alloc(2048))
  expect(await gap.wait()).toBeGreaterThanOrEqual(75)
  expect(await gap.wait()).toBe(0)

  // After a shrink, the reader clears starvation and waits again on the next oversize.
  truncateSync(walPath, 0)
  expect(await gap.wait()).toBe(0)
  writeFileSync(walPath, Buffer.alloc(2048))
  const secondWait = gap.wait()
  truncateSync(walPath, 0)
  expect(await secondWait).toBeGreaterThan(0)

  // Stat error again -> no wait.
  unlinkSync(walPath)
  expect(await gap.wait()).toBe(0)
})
