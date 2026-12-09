import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  isWindowsProcessStartTimeAvailable,
  readWindowsProcessCreationTime
} from '../windows/windows-process-table'
import {
  createWorkerThreadChildProcessTestEntry,
  createWorkerThreadChildProcessTestHost
} from './worker-thread-child-process-worker.test-fixtures'

let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>
let host: ReturnType<typeof createWorkerThreadChildProcessTestHost>

beforeAll(async () => {
  entry = await createWorkerThreadChildProcessTestEntry()
  host = createWorkerThreadChildProcessTestHost(entry.entryPath)
  host.releaseOutput()
})

afterAll(async () => {
  await host.dispose()
  await entry.dispose()
})

const closed = (child: ReturnType<typeof host.spawn>) =>
  new Promise<{ spawned: boolean; code: number | null }>((resolve) => {
    let spawned = false
    child.once('spawn', () => {
      spawned = true
    })
    child.once('close', (code: number | null) => resolve({ spawned, code }))
  })

// Runs real launches through the worker, and process creation can take seconds on Windows.
it('withdraws a queued launch whose flag was set, with no cancel ever sent', async () => {
  const marker = join(entry.directory, 'launched')
  const ahead = [1, 2, 3].map(() => host.spawn({ program: process.execPath, args: ['-e', ''] }))
  for (const child of ahead) {
    child.stdin.end()
  }
  const withdrawWhenSet = new Int32Array(new SharedArrayBuffer(4))
  const gated = host.spawn({
    program: process.execPath,
    args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`],
    withdrawWhenSet
  })
  gated.stdin.end()
  const gatedClosed = closed(gated)
  // Set as main records the root's exit; the worker reads it only once it dequeues the launch.
  Atomics.store(withdrawWhenSet, 0, 1)

  await Promise.all(ahead.map(closed))
  expect(await gatedClosed).toEqual({ spawned: false, code: null })
  expect(gated.pid).toBeUndefined()
  expect(existsSync(marker)).toBe(false)
}, 30_000)

// Runs real launches through the worker, and process creation can take seconds on Windows.
it.runIf(process.platform === 'win32' && isWindowsProcessStartTimeAvailable())(
  'withdraws a launch bound to a pid that names another process by its turn, and runs one still bound',
  async () => {
    const target = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore'
    })
    try {
      await once(target, 'spawn')
      const creationTimeMs = readWindowsProcessCreationTime(target.pid!)
      expect(creationTimeMs).not.toBeNull()
      const launch = (name: string, boundCreationTimeMs: number) => {
        const marker = join(entry.directory, name)
        const child = host.spawn({
          program: process.execPath,
          args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`],
          withdrawUnlessIdentity: [{ pid: target.pid!, creationTimeMs: boundCreationTimeMs }]
        })
        child.stdin.end()
        return closed(child).then((outcome) => ({ ...outcome, launched: existsSync(marker) }))
      }

      // A different creation time stands for the pid reused by another process while the launch was queued.
      expect(await launch('identity-reused', creationTimeMs! - 1)).toEqual({
        spawned: false,
        code: null,
        launched: false
      })
      expect(await launch('identity-bound', creationTimeMs!)).toEqual({
        spawned: true,
        code: 0,
        launched: true
      })
    } finally {
      target.kill()
    }
  },
  30_000
)

// The root exits at once; a detached grandchild holding its pipes keeps its close away until the go file exists (or 20 s).
const EXITS_HOLDING_PIPES = `
  const { spawn } = require('node:child_process')
  const hold = "const fs = require('node:fs'); setInterval(() => fs.existsSync(process.argv[1]) && process.exit(0), 20); setTimeout(() => process.exit(0), 20000)"
  spawn(process.execPath, ['-e', hold, process.argv[1]], { stdio: 'inherit', detached: true }).unref()
`

// Runs real launches through the worker, and process creation can take seconds on Windows.
it('withdraws a launch bound to a root that exited on the worker, with no flag set', async () => {
  const marker = join(entry.directory, 'bound-launched')
  const go = join(entry.directory, 'bound-go')
  const root = host.spawn({ program: process.execPath, args: ['-e', EXITS_HOLDING_PIPES, go] })
  root.stdin.end()
  const rootClosed = closed(root)
  try {
    await new Promise((resolve) => root.once('exit', resolve))
    // Main has seen this exit too, but sets no flag and sends no cancel: only the worker's own record can stop it.
    const bound = host.spawn(
      {
        program: process.execPath,
        args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, '')`]
      },
      root
    )
    bound.stdin.end()

    expect(await closed(bound)).toEqual({ spawned: false, code: null })
    expect(existsSync(marker)).toBe(false)
  } finally {
    writeFileSync(go, '')
    await rootClosed
  }
}, 30_000)
