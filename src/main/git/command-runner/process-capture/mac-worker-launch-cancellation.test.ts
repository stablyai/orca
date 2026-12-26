import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Worker } from 'node:worker_threads'
import { build } from 'esbuild'
import { posixProcessGroupQuiet } from '@orca/process-host/process-tree-termination'
import { setSpawnObserver } from '@orca/process-host/spawn-observer'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type * as ChildProcessHelperModule from '../../../worker-thread-child-process/child-process-helper'
import { execFileCaptureToTermination } from './exec-file-capture-to-termination'

const helperMock: { createHost: (() => Worker) | null } = vi.hoisted(() => ({ createHost: null }))

vi.mock('../../../worker-thread-child-process/child-process-helper', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessHelperModule>()
  return {
    ...actual,
    createChildProcessHost: () =>
      helperMock.createHost ? helperMock.createHost() : actual.createChildProcessHost()
  }
})

const originalPlatform = process.platform

async function buildBlockingWorkerEntry(): Promise<{
  entryPath: string
  dispose: () => Promise<void>
}> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-mac-worker-cancel-'))
  const entryPath = join(dir, 'blocking-worker-entry.cjs')
  const realProcessHostPath = resolve(
    __dirname,
    '../../../../packages/process-host/src/run-process.ts'
  )
  const shimPath = join(dir, 'blocking-process-host.ts')
  await writeFile(
    shimPath,
    [
      `import { workerData } from 'node:worker_threads'`,
      `import { spawnProcess as realSpawnProcess } from ${JSON.stringify(realProcessHostPath)}`,
      `export * from ${JSON.stringify(realProcessHostPath)}`,
      `export function spawnProcess(spec, selection) {`,
      `  const gates = workerData?.gates`,
      `  const marker = spec.args?.find((arg) => arg.startsWith('hold-slot='))`,
      `  let slot = -1`,
      `  if (gates && marker) {`,
      `    slot = Number(marker.slice('hold-slot='.length))`,
      `    Atomics.store(gates, slot + 2, 1)`,
      `    Atomics.notify(gates, slot + 2)`,
      `    Atomics.wait(gates, slot, 0, 15_000)`,
      `  }`,
      `  const child = realSpawnProcess(spec, selection)`,
      `  if (gates && slot === 0 && child.pid) {`,
      `    Atomics.store(gates, 4, child.pid)`,
      `  }`,
      `  return child`,
      `}`
    ].join('\n')
  )
  await build({
    entryPoints: [
      resolve(
        __dirname,
        '../../../worker-thread-child-process/worker-thread-child-process-entry.ts'
      )
    ],
    outfile: entryPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent',
    plugins: [
      {
        name: 'hold-spawn-process',
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^@orca\/process-host$/ }, (args) => {
            if (args.importer.endsWith('worker-thread-child-process-server.ts')) {
              return { path: shimPath }
            }
            return null
          })
        }
      }
    ]
  })
  return { entryPath, dispose: () => rm(dir, { recursive: true, force: true }) }
}

async function waitForGate(gates: Int32Array, index: number): Promise<boolean> {
  try {
    await vi.waitFor(
      () => {
        expect(Atomics.load(gates, index)).toBe(1)
      },
      { timeout: 5_000, interval: 15 }
    )
    return true
  } catch {
    return false
  }
}

describe.skipIf(process.platform === 'win32')('macOS worker launch cancellation', () => {
  let entry: { entryPath: string; dispose: () => Promise<void> }
  let scratchDir: string
  const workers: Worker[] = []
  let activeGates = new Int32Array(new SharedArrayBuffer(20))

  beforeAll(async () => {
    entry = await buildBlockingWorkerEntry()
    scratchDir = await mkdtemp(join(tmpdir(), 'orca-mac-worker-markers-'))
  })

  afterEach(async () => {
    Atomics.store(activeGates, 0, 1)
    Atomics.notify(activeGates, 0)
    Atomics.store(activeGates, 1, 1)
    Atomics.notify(activeGates, 1)
    helperMock.createHost = null
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    await Promise.all(workers.splice(0).map((worker) => worker.terminate()))
  })

  afterAll(async () => {
    await rm(scratchDir, { recursive: true, force: true })
    await entry.dispose()
  })

  function installDarwinBlockingWorker(): Int32Array {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '')
    const gates = new Int32Array(new SharedArrayBuffer(20))
    activeGates = gates
    helperMock.createHost = () => {
      const worker = new Worker(entry.entryPath, { workerData: { gates } })
      workers.push(worker)
      return worker
    }
    return gates
  }

  it('withdraws a write queued behind a held start when the write times out', async () => {
    const gates = installDarwinBlockingWorker()
    const markerPath = join(scratchDir, 'queued-write.txt')

    const heldFirst = execFileCaptureToTermination(
      process.execPath,
      ['-e', 'process.exit(0)', 'hold-slot=0'],
      { timeout: 10_000 }
    )
    const entered = await Promise.race([
      waitForGate(gates, 2),
      heldFirst.then(
        () => false,
        () => false
      )
    ])
    expect(entered).toBe(true)

    const queuedWrite = execFileCaptureToTermination(
      process.execPath,
      ['-e', 'require("node:fs").writeFileSync(process.argv[1], "wrote")', markerPath],
      { timeout: 150 }
    )
    await expect(queuedWrite).rejects.toThrow(/timed out/i)

    Atomics.store(gates, 0, 1)
    Atomics.notify(gates, 0)
    await heldFirst

    // Run one more quick command on the same worker so any queued launch would have started first.
    await execFileCaptureToTermination(process.execPath, ['-e', 'process.exit(0)'], {
      timeout: 5_000
    })
    expect(existsSync(markerPath)).toBe(false)
  })

  it('stops a held gh-style write on give-up even when the next start is also held', async () => {
    const gates = installDarwinBlockingWorker()
    const markerPath = join(scratchDir, 'held-write.txt')

    // Warm the worker so both spawns reach the server queue deterministically.
    await execFileCaptureToTermination(process.execPath, ['-e', 'process.exit(0)'], {
      timeout: 5_000
    })

    const heldWrite = execFileCaptureToTermination(
      process.execPath,
      [
        '-e',
        'setTimeout(() => require("node:fs").writeFileSync(process.argv[1], "wrote"), 400)',
        markerPath,
        'hold-slot=0'
      ],
      { timeout: 150 }
    )
    const heldNext = execFileCaptureToTermination(
      process.execPath,
      ['-e', 'process.exit(0)', 'hold-slot=1'],
      { timeout: 10_000 }
    )
    const writeEntered = await Promise.race([
      waitForGate(gates, 2),
      heldWrite.then(
        () => false,
        () => false
      )
    ])
    expect(writeEntered).toBe(true)

    try {
      // Wait until the timed-out write settles (withdrawPendingLaunch already posted before settle).
      await expect(heldWrite).rejects.toThrow(/timed out/i)

      // Release the timed-out write while the next start remains held on slot 1.
      // Wait until the worker enters slot 1 so any post-'spawn' round-trip from main cannot beat launchNext().
      Atomics.store(gates, 0, 1)
      Atomics.notify(gates, 0)
      Atomics.wait(gates, 3, 0, 5_000)
      expect(Atomics.load(gates, 3)).toBe(1)

      const writePid = Atomics.load(gates, 4)
      expect(writePid).toBeGreaterThan(1)
      await vi.waitFor(
        async () => {
          expect(await posixProcessGroupQuiet(writePid)).toBe(true)
        },
        { timeout: 2_000, interval: 25 }
      )
      expect(existsSync(markerPath)).toBe(false)
    } finally {
      Atomics.store(gates, 0, 1)
      Atomics.notify(gates, 0)
      Atomics.store(gates, 1, 1)
      Atomics.notify(gates, 1)
      await heldNext.catch(() => {})
    }
    expect(existsSync(markerPath)).toBe(false)
  })
})

it.skipIf(process.platform === 'win32')(
  'spawns synchronously after the canStart check without yielding',
  async () => {
    const events: string[] = []
    setSpawnObserver(() => {
      events.push('spawn')
    })
    try {
      await execFileCaptureToTermination(process.execPath, ['-e', '0'], {
        canStart: () => {
          events.push('check')
          queueMicrotask(() => events.push('revoked'))
          return true
        },
        onChildTerminated: () => {},
        terminationBarrier: true,
        timeout: 5_000
      })
    } finally {
      setSpawnObserver(null)
    }
    expect(events.slice(0, 2)).toEqual(['check', 'spawn'])
  }
)
