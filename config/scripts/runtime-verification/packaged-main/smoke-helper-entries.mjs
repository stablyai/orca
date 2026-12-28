import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { WORKER_THREAD_ENTRY_NAMES } from '../../../build-plugins/worker-thread-entry-names.ts'
import {
  ORCAD_CHILD_ENTRY_POINTS,
  orcadChildOutputFilename
} from '../../orcad-distribution/server-bundle/orcad-entry-build.mjs'

const loader = new URL('./load-helper.cjs', import.meta.url)
const workers = new Set(WORKER_THREAD_ENTRY_NAMES.map((name) => `${name}.js`))
const directory = resolve('out', 'orcad')
const entries = Object.values(ORCAD_CHILD_ENTRY_POINTS).map(orcadChildOutputFilename)

async function smoke(file, home) {
  const entry = join(directory, file)
  const env = { HOME: home, TMPDIR: home, ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
  const child = workers.has(file)
    ? new Worker(loader, {
        argv: [entry],
        env,
        workerData: {
          stateDirectory: home,
          cachePath: join(home, 'cache'),
          filename: join(home, 'journal.db'),
          originalFilename: join(home, 'original.db'),
          databasePath: join(home, 'profile.db'),
          profileId: 'test',
          targetPath: join(home, 'backup.db')
        }
      })
    : fork(loader, [entry], { cwd: home, env })
  try {
    const [code] = await once(child, 'exit', { signal: AbortSignal.timeout(10_000) })
    assert.equal(code, 0, entry)
  } finally {
    if (child instanceof Worker) {
      await child.terminate()
    } else if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }
}

for (const file of entries) {
  const home = mkdtempSync(join(tmpdir(), 'orca-helper-'))
  try {
    await smoke(file, home)
  } catch (cause) {
    throw new Error(`Failed to load ${file}`, { cause })
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
console.log(`Loaded ${entries.length} helpers in ${directory}`)
