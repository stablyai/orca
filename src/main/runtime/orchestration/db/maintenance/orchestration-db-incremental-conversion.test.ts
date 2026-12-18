import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'
import {
  convertToIncrementalAtQuit,
  mayConvertAtQuit
} from './orchestration-db-incremental-conversion'

let dir: string | undefined
afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// The case the old rename swap failed: an outside connection that keeps the file open across quit and
// relaunch must find every commit, its own after the conversion included, in one intact file.
it('converts in place without losing an outside connection’s commits', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-conversion-'))
  const filename = join(dir, 'orchestration.db')
  const runtime = new DatabaseSync(filename)
  runtime.exec(`PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY, body BLOB)`)
  const insert = runtime.prepare('INSERT INTO t (body) VALUES (randomblob(4000))')
  for (let i = 0; i < 2000; i++) {
    insert.run()
  }
  runtime.exec('DELETE FROM t WHERE id % 2 = 0')
  const before = statSync(filename).size
  const outside = new DatabaseSync(filename)
  expect(outside.prepare('SELECT count(*) AS n FROM t').get()?.n).toBe(1000)

  const result = await convertToIncrementalAtQuit(filename, async () => runtime.close())
  expect(result.kind).toBe('converted')

  outside.exec(`INSERT INTO t (body) VALUES (x'01')`)
  expect(outside.prepare('SELECT count(*) AS n FROM t').get()?.n).toBe(1001)
  const relaunch = new DatabaseSync(filename)
  expect(relaunch.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok')
  expect(relaunch.prepare('PRAGMA auto_vacuum').get()?.auto_vacuum).toBe(2)
  expect(relaunch.prepare('SELECT count(*) AS n FROM t').get()?.n).toBe(1001)
  outside.close()
  relaunch.close()
  expect(statSync(filename).size).toBeLessThan(before * 0.7)
})

// A conversion stopped at the budget keeps its try; a file gets three, then quits stop paying for it.
it('gives a legacy file three conversion tries across quits', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-conversion-'))
  const filename = join(dir, 'orchestration.db')
  const tries: boolean[] = []
  for (let i = 0; i < 4; i++) {
    tries.push(await mayConvertAtQuit(filename, 4096))
  }
  expect(tries).toEqual([true, true, true, false])
})
