// @orca-isolated-worker -- Suite hooks own the temporary SQL worker bundle.
import { build } from 'esbuild'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll } from 'vitest'

let bundleRoot = ''

beforeAll(async () => {
  bundleRoot = mkdtempSync(join(tmpdir(), 'orca-journal-sql-worker-'))
  await build({
    entryPoints: [
      resolve('src/main/native-chat/agent-session-journal/journal-sql-worker-entry.ts'),
      resolve('src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts')
    ],
    outdir: bundleRoot,
    // 仅测试 worker 在真正进入 SQLite 写锁边界时发信号，避免用主进程入队推断。
    banner: {
      js: `{
      const lock = require('node:worker_threads').getEnvironmentData('orca:writer-lock')
      if (lock && !require('node:worker_threads').isMainThread) {
        const prototype = require('node:sqlite').DatabaseSync.prototype
        const run = prototype.exec
        prototype.exec = function(sql) {
          if (sql === 'BEGIN IMMEDIATE') Atomics.compareExchange(lock, 0, 1, 2)
          return run.call(this, sql)
        }
      }
    }`
    },
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
})
afterAll(() => rmSync(bundleRoot, { recursive: true, force: true }))

export const journalSqlWorkerPath = (): string => join(bundleRoot, 'journal-sql-worker-entry.js')
export const journalSqlReaderPath = (): string => join(bundleRoot, 'journal-sql-reader-entry.js')
