// @orca-isolated-worker -- Each suite cleans up its own staging directory.
import { existsSync, mkdtempSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll } from 'vitest'

const runDirectory = process.env.ORCA_TEST_RUN_DIRECTORY
const sharedRoot = runDirectory && join(runDirectory, 'journal-sql-workers')
let staging = ''

beforeAll(async () => {
  if (sharedRoot && existsSync(sharedRoot)) {
    return
  }
  const { build, stop: stopEsbuild } = await import('esbuild')
  staging = mkdtempSync(join(runDirectory || tmpdir(), 'orca-journal-sql-worker-'))
  try {
    await build({
      entryPoints: [
        resolve('src/main/native-chat/agent-session-journal/journal-sql-worker-entry.ts'),
        resolve('src/main/native-chat/agent-session-journal/journal-sql-reader-entry.ts')
      ],
      outdir: staging,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      logLevel: 'silent'
    })
  } finally {
    await stopEsbuild()
  }
  if (sharedRoot) {
    // Publish both files together. A sibling suite may have won the race.
    try {
      renameSync(staging, sharedRoot)
    } catch (error) {
      if (!existsSync(sharedRoot)) {
        throw error
      }
    }
  }
})
afterAll(() => {
  if (staging) {
    rmSync(staging, { recursive: true, force: true })
  }
})

export const journalSqlWorkerPath = (): string =>
  join(sharedRoot || staging, 'journal-sql-worker-entry.js')
export const journalSqlReaderPath = (): string =>
  join(sharedRoot || staging, 'journal-sql-reader-entry.js')
