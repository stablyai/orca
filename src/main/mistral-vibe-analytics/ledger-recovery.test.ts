import type * as FsPromises from 'node:fs/promises'
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { mkdtempSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { scanMistralVibeUsage } from './scanner'
import { openVibeLedger, vibeLedgerPath } from './ledger-database'
import { vibeLiveUsageRoot, vibeUsageHash } from './live-usage-index'
import type { VibeSessionRollup } from './types'

const faults = vi.hoisted(
  (): {
    list?: (path: string) => Promise<void>
    stat?: (path: string) => void
    open?: (path: string) => void
    afterHandleStat?: (path: string) => Promise<void>
  } => ({})
)
vi.mock('node:fs/promises', async (load) => {
  const fs = await load<typeof FsPromises>()
  return {
    ...fs,
    readdir: async (...args: Parameters<typeof fs.readdir>) => {
      await faults.list?.(String(args[0]))
      return fs.readdir(...args)
    },
    stat: (...args: Parameters<typeof fs.stat>) => {
      faults.stat?.(String(args[0]))
      return fs.stat(...args)
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      faults.open?.(String(args[0]))
      const handle = await fs.open(...args)
      handle.stat = new Proxy(handle.stat, {
        async apply(target, _receiver, options) {
          const result = await Reflect.apply(target, handle, options)
          await faults.afterHandleStat?.(String(args[0]))
          return result
        }
      })
      return handle
    }
  }
})

let root: string
let a: string
let b: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vibe-recovery-'))
  a = join(root, 'account-a')
  b = join(root, 'account-b')
  await Promise.all([a, b].map((home) => mkdir(vibeLiveUsageRoot(home), { recursive: true })))
})
afterEach(async () => {
  faults.list = undefined
  faults.stat = undefined
  faults.open = undefined
  faults.afterHandleStat = undefined
  await rm(root, { recursive: true, force: true })
})

async function publish(home: string, id: string, count: number) {
  const file = join(vibeLiveUsageRoot(home), `${vibeUsageHash(id)}.json`)
  const temp = `${file}.tmp`
  await writeFile(
    temp,
    JSON.stringify({
      sessionId: id,
      turnId: 'one',
      eventKey: id,
      timestamp: '2026-02-01T10:00:00Z',
      cwd: home,
      model: 'test',
      inputTokens: count,
      cachedInputTokens: 0,
      outputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: count
    })
  )
  await rename(temp, file)
  return file
}
function scan(
  previousFiles: VibeSessionRollup[] = [],
  onProgress?: (n: number) => void,
  homes = [a, b]
) {
  return scanMistralVibeUsage([], homes, onProgress, previousFiles, root)
}
function totals(result: Awaited<ReturnType<typeof scan>>) {
  return Object.fromEntries(result.sessions.map((row) => [row.sessionId, row.totalTokens]))
}
function deny() {
  throw Object.assign(new Error('Access denied'), { code: 'EACCES' })
}

it('retains a verified observation that grows past the bound during a read and retries it', async () => {
  const file = await publish(a, 'growing', 3)
  const initial = await scan()
  await publish(a, 'growing', 5)
  faults.afterHandleStat = async (path) => {
    if (path === file) {
      faults.afterHandleStat = undefined
      await writeFile(file, ' '.repeat(65537))
    }
  }
  expect(totals(await scan(initial.processedFiles))).toEqual({ growing: 3 })
  const row = {
    sessionId: 'growing',
    turnId: 'one',
    eventKey: 'growing',
    timestamp: '2026-02-01T10:00:00Z',
    cwd: a,
    model: 'test',
    inputTokens: 7,
    outputTokens: 0,
    cachedInputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 7
  }
  await writeFile(file, JSON.stringify(row))
  expect(totals(await scan(initial.processedFiles))).toEqual({ growing: 7 })
})

it('keeps mirrored rows when the directory changes during enumeration or during file reads', async () => {
  await publish(a, 'old', 2)
  const removed = await publish(a, 'pending-removal', 1)
  const original = await scan()
  await rm(removed)
  await publish(a, 'old', 5)
  const directory = vibeLiveUsageRoot(a),
    moved = `${directory}-away`
  faults.list = async (path) => {
    if (path === directory) {
      await rename(directory, moved)
      await mkdir(directory)
    }
  }
  const interrupted = await scan(original.processedFiles)
  expect(totals(interrupted)).toEqual({ old: 2, 'pending-removal': 1 })
  expect(interrupted.scanWarning).toContain(a)
  faults.list = undefined
  await rm(directory, { recursive: true })
  await rename(moved, directory)
  // The enumeration now succeeds, but a different directory is visible at the publication fence.
  let swapped = false
  const interruptedRead = await scan(interrupted.processedFiles, () => {
    if (!swapped) {
      swapped = true
      renameSync(directory, moved)
      renameSync(mkdtempSync(join(root, 'empty-')), directory)
    }
  })
  expect(swapped).toBe(true)
  expect(totals(interruptedRead)).toEqual({ old: 2, 'pending-removal': 1 })
  expect(interruptedRead.scanWarning).toContain(a)
  await rm(directory, { recursive: true })
  await rename(moved, directory)
  const restored = await scan(interruptedRead.processedFiles)
  expect(totals(restored)).toEqual({ old: 5 })
  await rm(directory, { recursive: true })
  expect(totals(await scan(restored.processedFiles))).toEqual({})
})

it('recovers mixed atomic replacements and additions, denied membership and denied first observations', async () => {
  await publish(a, 'old', 2)
  await publish(b, 'healthy', 1)
  let r = await scan()
  await publish(a, 'old', 7)
  const fresh = await publish(a, 'new', 3)
  await publish(b, 'healthy', 5)
  faults.stat = (p) => {
    if (p === vibeLiveUsageRoot(a)) {
      deny()
    }
  }
  r = await scan(r.processedFiles)
  expect(totals(r)).toEqual({ old: 2, healthy: 5 })
  expect(r.scanWarning).toContain(a)
  faults.stat = undefined
  faults.list = async (p) => {
    if (p === vibeLiveUsageRoot(a)) {
      deny()
    }
  }
  r = await scan(r.processedFiles)
  expect(totals(r)).toEqual({ old: 2, healthy: 5 })
  expect(r.scanWarning).toContain(a)
  faults.list = undefined
  faults.open = (p) => {
    if (p === fresh) {
      deny()
    }
  }
  r = await scan(r.processedFiles)
  expect(totals(r)).toEqual({ old: 7, healthy: 5 })
  expect(r.scanWarning).toContain(a)
  faults.open = undefined
  r = await scan(r.processedFiles)
  expect(totals(r)).toEqual({ old: 7, new: 3, healthy: 5 })
  expect(r.scanWarning).toBeNull()
  const oldMirror = (await openVibeLedger(root, a, false))!
  oldMirror
    .prepare(
      "UPDATE legacy SET fingerprint='unread',session_id=NULL,body=NULL WHERE session_id='new'"
    )
    .run()
  oldMirror.prepare("DELETE FROM sessions WHERE id='new'").run()
  oldMirror.prepare('UPDATE legacy_refresh SET stamp=substr(stamp,4)').run()
  oldMirror.close()
  expect(totals(await scan())).toEqual({ old: 7, new: 3, healthy: 5 })
  const interrupted = new DOMException('cancelled', 'AbortError')
  faults.stat = () => {
    throw interrupted
  }
  await expect(scan(r.processedFiles)).rejects.toBe(interrupted)
  const io = Object.assign(new Error('storage I/O failed'), { code: 'EIO' })
  faults.stat = () => {
    throw io
  }
  await expect(scan(r.processedFiles)).rejects.toBe(io)
})

it('retains the last verified totals from a corrupt database while another home refreshes, until repair or removal', async () => {
  await publish(a, 'damaged', 5)
  await publish(b, 'healthy', 4)
  const initial = await scan(),
    path = vibeLedgerPath(root, a),
    saved = await readFile(path)
  const broken = Buffer.from('This is not a SQLite database'.repeat(200))
  await writeFile(path, broken)
  await publish(b, 'healthy', 7)
  const retained = await scan(initial.processedFiles)
  expect(totals(retained)).toEqual({ damaged: 5, healthy: 7 })
  expect(retained.scanWarning).toContain(a)
  const afterScan = await readFile(path)
  expect(afterScan.length).toBe(broken.length)
  expect(afterScan.equals(broken)).toBe(true)
  const olderCache = initial.processedFiles.map(
    ({
      ledgerHomes: _ledgerHomes,
      readingRoster: _readingRoster,
      readingHomes: _readingHomes,
      timeZone: _timeZone,
      recoverySources: _recoverySources,
      recoveryReading: _recoveryReading,
      ...row
    }) => ({
      ...row,
      integrity: vibeUsageHash(
        JSON.stringify([row.id, row.fingerprint, row.sessions, row.dailyAggregates, row.cursor])
      )
    })
  )
  const uncertain = await scan(olderCache)
  expect(uncertain.preserveSourceCache).toBe(true)
  expect(totals(uncertain)).toEqual({ healthy: 7 })
  const cold = await scan()
  expect(totals(cold)).toEqual({ healthy: 7 })
  expect(cold.scanWarning).toContain(a)
  expect(totals(await scan(retained.processedFiles, undefined, [b]))).toEqual({ healthy: 7 })
  await writeFile(path, saved)
  await publish(a, 'damaged', 8)
  const repaired = await scan(retained.processedFiles)
  expect(totals(repaired)).toEqual({ damaged: 8, healthy: 7 })
  expect(repaired.scanWarning).toBeNull()
})

it('isolates SQLite corruption encountered after opening the database and enumerating sessions', async () => {
  await publish(a, 'old', 2)
  await publish(b, 'healthy', 3)
  await scan()
  const path = vibeLedgerPath(root, a)
  const db = (await openVibeLedger(root, a, false))!
  const page = Number(
    db.prepare("SELECT rootpage FROM sqlite_master WHERE name='legacy'").get()?.rootpage
  )
  const size = Number(db.pragma('page_size', { simple: true }))
  db.close()
  const damaged = await readFile(path)
  damaged[(page - 1) * size] = 0xff
  await writeFile(path, damaged)
  const partial = await scan()
  expect(totals(partial)).toEqual({ healthy: 3 })
  expect(partial.scanWarning).toContain(a)
  const afterScan = await readFile(path)
  expect(afterScan.length).toBe(damaged.length)
  expect(afterScan.equals(damaged)).toBe(true)
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'isolates a real mirror access denial while healthy homes advance and retries after repair',
  async () => {
    a = join(
      root,
      'managed-data-accounts',
      'mistral-vibe',
      '11111111-1111-4111-8111-111111111111',
      'data'
    )
    await mkdir(vibeLiveUsageRoot(a), { recursive: true })
    await publish(a, 'old', 3)
    await publish(b, 'healthy', 2)
    const initial = await scan()
    await publish(b, 'healthy', 5)
    await chmod(dirname(a), 0o000)
    try {
      const partial = await scan(initial.processedFiles)
      expect(totals(partial)).toEqual({ old: 3, healthy: 5 })
      expect(partial.scanWarning).toContain('temporarily inaccessible')
      expect(totals(await scan(partial.processedFiles, undefined, [b]))).toEqual({ healthy: 5 })
    } finally {
      await chmod(dirname(a), 0o700)
    }
    await publish(a, 'old', 7)
    const recovered = await scan(initial.processedFiles)
    expect(totals(recovered)).toEqual({ old: 7, healthy: 5 })
    expect(recovered.scanWarning).toBeNull()
  }
)

it('clears a temporary home warning when a late-corruption restart reads that home successfully', async () => {
  await publish(a, 'old', 2)
  await publish(b, 'broken', 3)
  const initial = await scan()
  const path = vibeLedgerPath(root, b)
  const db = (await openVibeLedger(root, b, false))!
  const page = Number(
    db.prepare("SELECT rootpage FROM sqlite_master WHERE name='legacy'").get()?.rootpage
  )
  const size = Number(db.pragma('page_size', { simple: true }))
  db.close()
  const damaged = await readFile(path)
  damaged[(page - 1) * size] = 0xff
  await writeFile(path, damaged)
  await publish(a, 'old', 5)
  faults.stat = (path) => {
    if (path === vibeLiveUsageRoot(a)) {
      faults.stat = undefined
      deny()
    }
  }
  const result = await scan(initial.processedFiles.filter((row) => row.id === 'old'))
  expect(totals(result)).toEqual({ old: 5 })
  expect(result.scanWarning).toContain(b)
  expect(result.scanWarning).not.toContain(a)
})
