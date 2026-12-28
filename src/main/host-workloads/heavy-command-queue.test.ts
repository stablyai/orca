import { afterEach, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { watch } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawnProcess } from '@orca/process-host'
import {
  defaultHeavyCommandPolicy,
  heavyCommandRequiredAvailableMemoryBytes,
  heavyCommandWaitReason
} from '../../shared/host-workloads/heavy-command-policy'
import { HeavyCommandQueue } from './heavy-command-queue'
import { readHeavyCommandOwner } from './heavy-command-owner'
import {
  effectiveHostTotalMemoryBytes,
  isHeavyCommandPressure,
  parseDarwinVmPressureLevel,
  unknownHeavyCommandPressure
} from './heavy-command-pressure'
import { posixHeavyCommandShim } from './heavy-command-shims'
import { buildUnixCliLauncher } from '../cli/launchers/cli-dev-launcher'
import SyncDatabase from '../sqlite/sync-database'
import { HeavyCommandNotReadyError } from './heavy-command-worker-protocol'

const require = createRequire(import.meta.url)
const directories: string[] = []
const queues: HeavyCommandQueue[] = []
const children: ReturnType<typeof spawnProcess>[] = []
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null) {
      child.kill('SIGKILL')
    }
  }
  for (const queue of queues.splice(0)) {
    queue.close()
  }
  for (const path of directories.splice(0)) {
    await rm(path, { recursive: true, force: true })
  }
})

async function openQueue() {
  const root = await mkdtemp(join(tmpdir(), 'orca-heavy-queue-'))
  directories.push(root)
  const directory = join(root, 'queue')
  const queue = await HeavyCommandQueue.open({
    directory,
    database: join(directory, 'queue.sqlite'),
    policy: join(directory, 'settings', 'policy.json')
  })
  queues.push(queue)
  await queue.configure({
    ...defaultHeavyCommandPolicy(16 * 1024 ** 3),
    maxConcurrent: 2,
    minimumAvailableMemoryBytes: 1024,
    minimumFreeDiskBytes: 1024
  })
  await queue.samplePressure(async () => ({
    ...unknownHeavyCommandPressure(),
    availableMemoryBytes: 8 * 1024 ** 3,
    freeDiskBytes: 100 * 1024 ** 3,
    // ast-grep-ignore: test-no-wall-clock -- Independent processes validate the same real host sample.
    collectedAt: Date.now()
  }))
  return { directory, queue }
}

// ast-grep-ignore: test-timeout-needs-reason -- Six independent runtimes must complete real SQLite contention.
it('reserves at most two host slots across six independent processes', async () => {
  const { directory, queue } = await openQueue()
  const fixture = resolve('src/main/host-workloads/heavy-command-process.test-fixture.ts')
  const completion = Array.from({ length: 6 }, (_, index) => {
    const child = spawnProcess({
      program: require.resolve('bun/bin/bun.exe'),
      args: [fixture, directory, String(index)],
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
      stdio: ['ignore', 'ignore', 'pipe']
    })
    children.push(child)
    let error = ''
    child.stderr?.on('data', (data: Buffer) => {
      error += data.toString()
    })
    return new Promise<void>((done, fail) => {
      child.once('error', fail)
      child.once('exit', (code) =>
        code === 0 ? done() : fail(new Error(error || `Worker exited ${code}`))
      )
    })
  })
  const all = Promise.all(completion)
  void all.catch(() => undefined)
  await expect
    .poll(async () => (await readdir(directory)).filter((name) => name.endsWith('.ready')).length)
    .toBe(6)
  expect(queue.status().jobs.map((job) => job.position)).toEqual([1, 2, 3, 4, 5, 6])
  let sampling = false
  let resample = false
  let samplerDone: Promise<void> = Promise.resolve()
  const triggerSample = (): void => {
    if (sampling) {
      resample = true
      return
    }
    sampling = true
    samplerDone = (async () => {
      try {
        do {
          resample = false
          await queue.samplePressure(async () => ({
            ...unknownHeavyCommandPressure(),
            availableMemoryBytes: 8 * 1024 ** 3,
            freeDiskBytes: 100 * 1024 ** 3,
            // ast-grep-ignore: test-no-wall-clock -- Independent processes validate the same real host sample.
            collectedAt: Date.now()
          }))
        } while (resample)
      } finally {
        sampling = false
      }
    })()
  }
  const watcher = watch(directory, () => triggerSample())
  await writeFile(join(directory, 'go'), '')
  try {
    await all
  } finally {
    watcher.close()
    resample = false
    await samplerDone
  }
  let running = 0
  let peak = 0
  const events = (await readFile(join(directory, 'events'), 'utf8')).trim().split('\n')
  for (const event of events) {
    running += event.startsWith('+') ? 1 : -1
    peak = Math.max(peak, running)
    expect(running).toBeGreaterThanOrEqual(0)
    expect(running).toBeLessThanOrEqual(2)
  }
  expect(events).toHaveLength(12)
  expect(peak).toBe(2)
  expect(running).toBe(0)
  expect(queue.status().jobs).toEqual([])
}, 20_000)

it('retains live leases, cancels queued work and validates nested reservations', async () => {
  const { queue } = await openQueue()
  const owner = await readHeavyCommandOwner()
  const first = await queue.enqueue({ owner, kind: 'build', label: 'build', cwd: '/workspace' })
  const cancelled = await queue.enqueue({ owner, kind: 'test', label: 'test', cwd: '/folder' })
  expect((await queue.admit(first)).admitted).toBe(true)
  expect(queue.inheritedLease(first)).toBe(true)
  await queue.started(first, process.pid)
  expect(queue.inheritedLease(first)).toBe(true)
  expect(queue.inheritedLease({ ...first, token: 'wrong' })).toBe(false)
  await queue.pruneExited()
  expect(queue.status().occupiedSlots).toBe(1)
  await queue.control(cancelled.id, 'cancel')
  await expect(queue.admit(cancelled)).rejects.toThrow('removed')
  await expect(queue.control(first.id, 'cancel')).rejects.toThrow('terminal')
  await queue.control(first.id, 'bypass')
  expect(queue.status().occupiedSlots).toBe(0)
  expect(queue.inheritedLease(first)).toBe(true)
  await queue.release(first)
  expect(queue.inheritedLease(first)).toBe(false)
})

it('releases a stuck starting slot immediately on bypass so queued commands can proceed', async () => {
  const { queue } = await openQueue()
  await queue.configure({ ...queue.status().policy, maxConcurrent: 1 })
  const owner = await readHeavyCommandOwner()
  const stuck = await queue.enqueue({ owner, kind: 'build', label: 'stuck', cwd: '/workspace' })
  const waiting = await queue.enqueue({ owner, kind: 'test', label: 'waiting', cwd: '/workspace' })
  expect((await queue.admit(stuck)).admitted).toBe(true)
  expect(queue.status().jobs.find((job) => job.id === stuck.id)?.state).toBe('starting')
  expect(queue.status().occupiedSlots).toBe(1)
  expect((await queue.admit(waiting)).admitted).toBe(false)

  const released = await queue.control(stuck.id, 'bypass')
  expect(released.occupiedSlots).toBe(0)
  expect(released.jobs.find((job) => job.id === stuck.id)?.state).toBe('bypassed')
  expect((await queue.admit(waiting)).admitted).toBe(true)
})

it('retains an unregistered child reservation and distinguishes reused process identities', async () => {
  const { queue } = await openQueue()
  await queue.configure({ ...queue.status().policy, maxConcurrent: 1 })
  const owner = await readHeavyCommandOwner()
  if (owner.marker === null) {
    throw new Error('The process identity is required for this invariant')
  }
  const first = await queue.enqueue({
    owner: { ...owner, marker: 'earlier-wrapper' },
    kind: 'build',
    label: 'build',
    cwd: '/folder'
  })
  await queue.admit(first)
  const next = await queue.enqueue({ owner, kind: 'test', label: 'test', cwd: '/folder' })
  await queue.database.write((db) => {
    db.prepare('UPDATE heavy_command_jobs SET updated_at = ?').run(1)
  })
  await queue.pruneExited()
  expect((await queue.admit(next)).admitted).toBe(false)
  expect(queue.status().occupiedSlots).toBe(1)
  const released = await queue.control(first.id, 'bypass')
  expect(released.occupiedSlots).toBe(0)
  expect(released.jobs.find((job) => job.id === first.id)?.state).toBe('bypassed')
  await queue.pruneExited()
  expect((await queue.admit(next)).admitted).toBe(true)
  await queue.started(next, process.pid)
  await queue.database.write((db) => {
    db.prepare('UPDATE heavy_command_jobs SET owner_marker = ?, updated_at = ? WHERE id = ?').run(
      'earlier-wrapper',
      1,
      next.id
    )
  })
  await queue.pruneExited()
  expect(queue.status().occupiedSlots).toBe(1)
  await queue.database.write((db) => {
    db.prepare('UPDATE heavy_command_jobs SET process_marker = ?, updated_at = ? WHERE id = ?').run(
      'earlier-child',
      1,
      next.id
    )
  })
  await queue.pruneExited()
  expect(queue.status().jobs).toEqual([])
})

it('persists policy revisions and refuses stale writes or absent pressure', async () => {
  const { directory, queue } = await openQueue()
  const previous = queue.status().policy
  await queue.configure({ ...previous, maxConcurrent: 1 })
  await expect(queue.configure({ ...previous, maxConcurrent: 8 })).rejects.toThrow('changed')
  const reopened = await HeavyCommandQueue.open({
    directory,
    database: join(directory, 'queue.sqlite'),
    policy: join(directory, 'settings', 'policy.json')
  })
  queues.push(reopened)
  expect(reopened.status().policy.maxConcurrent).toBe(1)
  expect(reopened.status().policy.revision).toBe('2')
  await queue.database.write((db) => {
    db.prepare('UPDATE heavy_command_pressure SET payload = NULL WHERE id = 1').run()
  })
  const lease = await queue.enqueue({
    owner: await readHeavyCommandOwner(),
    kind: 'test',
    label: 'test',
    cwd: directory
  })
  expect((await queue.admit(lease)).admitted).toBe(false)
  expect(queue.status().waitReason).toBe('unavailable')
  await queue.control(lease.id, 'bypass')
  expect((await queue.admit(lease)).admitted).toBe(true)
})

it('lets only the host initialize and migrate a queue before clients join it', async () => {
  const directory = join(await mkdtemp(join(tmpdir(), 'orca-heavy-ready-')), 'queue')
  directories.push(resolve(directory, '..'))
  const paths = { directory, database: join(directory, 'queue.sqlite'), policy: null }
  await expect(HeavyCommandQueue.open(paths)).rejects.toBeInstanceOf(HeavyCommandNotReadyError)
  await mkdir(directory, { mode: 0o700 })
  const db = new SyncDatabase(paths.database)
  db.exec('PRAGMA user_version = 1')
  await expect(HeavyCommandQueue.open(paths)).rejects.toBeInstanceOf(HeavyCommandNotReadyError)
  expect(db.pragma('user_version', { simple: true })).toBe(1)
  db.exec('PRAGMA user_version = 99')
  await expect(HeavyCommandQueue.open(paths)).rejects.not.toBeInstanceOf(HeavyCommandNotReadyError)
  db.exec('PRAGMA user_version = 0')
  db.close()
  const host = await HeavyCommandQueue.open({ ...paths, policy: join(directory, 'policy.json') })
  queues.push(host)
  const client = await HeavyCommandQueue.open(paths)
  queues.push(client)
  expect(client.status().policy).toEqual(host.status().policy)
})

it('migrates a previous host database without losing queued work or policy', async () => {
  const { directory, queue } = await openQueue()
  const lease = await queue.enqueue({
    owner: await readHeavyCommandOwner(),
    kind: 'test',
    label: 'saved test',
    cwd: directory
  })
  const policy = queue.status().policy
  queue.database.connection.exec('ALTER TABLE heavy_command_jobs DROP COLUMN process_marker')
  queue.database.connection.exec('PRAGMA user_version = 1')
  queue.close()
  queues.splice(queues.indexOf(queue), 1)
  const reopened = await HeavyCommandQueue.open({
    directory,
    database: join(directory, 'queue.sqlite'),
    policy: join(directory, 'settings', 'policy.json')
  })
  queues.push(reopened)
  expect(reopened.status().policy).toEqual(policy)
  expect(reopened.status().jobs.map((job) => job.id)).toEqual([lease.id])
  expect(reopened.database.connection.pragma('user_version', { simple: true })).toBe(2)
})

it('blocks concurrent double-admission until a fresh post-start sample with per-slot memory headroom', async () => {
  const GIB = 1024 ** 3
  expect(defaultHeavyCommandPolicy(8 * GIB).nodeHeapMiB).toBe(2048)
  expect(defaultHeavyCommandPolicy(16 * GIB).nodeHeapMiB).toBe(4096)
  expect(defaultHeavyCommandPolicy(24 * GIB).nodeHeapMiB).toBe(4096)

  const { queue } = await openQueue()
  const policy24G = {
    ...defaultHeavyCommandPolicy(24 * GIB),
    minimumFreeDiskBytes: 1024,
    revision: queue.status().policy.revision
  }
  expect(heavyCommandRequiredAvailableMemoryBytes(policy24G, 0)).toBe(4 * GIB)
  expect(heavyCommandRequiredAvailableMemoryBytes(policy24G, 1)).toBe(6 * GIB)
  await queue.configure(policy24G)
  await queue.database.write((db) => {
    db.prepare('UPDATE heavy_command_pressure SET payload = NULL WHERE id = 1').run()
  })
  await queue.samplePressure(async () => ({
    ...unknownHeavyCommandPressure(),
    totalMemoryBytes: 24 * GIB,
    availableMemoryBytes: 8 * GIB,
    freeDiskBytes: 100 * GIB,
    // ast-grep-ignore: test-no-wall-clock -- Queue staleness compares against real SQLite timestamps.
    collectedAt: Date.now()
  }))

  const owner = await readHeavyCommandOwner()
  const first = await queue.enqueue({ owner, kind: 'build', label: 'first', cwd: '/workspace' })
  const second = await queue.enqueue({ owner, kind: 'test', label: 'second', cwd: '/workspace' })

  expect((await queue.admit(first)).admitted).toBe(true)
  const blockedSameSample = await queue.admit(second)
  expect(blockedSameSample.admitted).toBe(false)
  expect(blockedSameSample.status.waitReason).toBe('unavailable')

  let sampleCount = 0
  await queue.samplePressure(async () => {
    sampleCount += 1
    return {
      ...unknownHeavyCommandPressure(),
      totalMemoryBytes: 24 * GIB,
      availableMemoryBytes: 5 * GIB,
      freeDiskBytes: 100 * GIB,
      // ast-grep-ignore: test-no-wall-clock -- Queue staleness compares against real SQLite timestamps.
      collectedAt: Date.now()
    }
  })
  expect(sampleCount).toBe(1)
  const blockedReserve = await queue.admit(second)
  expect(blockedReserve.admitted).toBe(false)
  expect(blockedReserve.status.waitReason).toBe('memory')

  await queue.started(first, process.pid)
  await queue.samplePressure(async () => {
    sampleCount += 1
    return {
      ...unknownHeavyCommandPressure(),
      totalMemoryBytes: 24 * GIB,
      availableMemoryBytes: 6 * GIB,
      freeDiskBytes: 100 * GIB,
      // ast-grep-ignore: test-no-wall-clock -- Queue staleness compares against real SQLite timestamps.
      collectedAt: Date.now()
    }
  })
  expect(sampleCount).toBe(2)
  expect((await queue.admit(second)).admitted).toBe(true)
})

it('relies on macOS kernel VM pressure when available and falls back to swap-byte guards otherwise', () => {
  const GIB = 1024 ** 3
  const policy = defaultHeavyCommandPolicy(24 * GIB)
  const healthyBaseline = {
    totalMemoryBytes: 24 * GIB,
    availableMemoryBytes: 8 * GIB,
    compressedMemoryBytes: 4 * GIB,
    swapTotalBytes: 1 * GIB,
    swapFreeBytes: Math.floor(0.2 * GIB),
    swapKind: 'swap' as const,
    vmPressureLevel: 1,
    freeDiskBytes: 100 * GIB,
    collectedAt: 1_000
  }

  expect(parseDarwinVmPressureLevel('1\n')).toBe(1)
  expect(parseDarwinVmPressureLevel('2\n')).toBe(2)
  expect(parseDarwinVmPressureLevel('4\n')).toBe(4)
  expect(parseDarwinVmPressureLevel('not-a-number')).toBeNull()

  const { vmPressureLevel: _omitted, ...legacyPressure } = healthyBaseline
  expect(isHeavyCommandPressure(legacyPressure)).toBe(true)
  expect(isHeavyCommandPressure(healthyBaseline)).toBe(true)
  expect(isHeavyCommandPressure({ ...healthyBaseline, vmPressureLevel: null })).toBe(true)
  expect(isHeavyCommandPressure({ ...healthyBaseline, vmPressureLevel: -1 })).toBe(false)

  // Normal kernel VM pressure (1) admits even with retained cold swap or low free swap before dynamic growth.
  expect(heavyCommandWaitReason(policy, healthyBaseline, 0)).toBeNull()
  const retainedColdSwap = {
    ...healthyBaseline,
    compressedMemoryBytes: 10 * GIB,
    swapTotalBytes: 54 * GIB,
    swapFreeBytes: Math.floor(0.4 * GIB),
    vmPressureLevel: 1
  }
  const lowDynamicSwapFree = {
    ...healthyBaseline,
    compressedMemoryBytes: 4 * GIB,
    swapTotalBytes: 10 * GIB,
    swapFreeBytes: Math.floor(0.2 * GIB),
    vmPressureLevel: 1
  }
  expect(heavyCommandWaitReason(policy, retainedColdSwap, 0)).toBeNull()
  expect(heavyCommandWaitReason(policy, retainedColdSwap, 1)).toBeNull()
  expect(heavyCommandWaitReason(policy, lowDynamicSwapFree, 0)).toBeNull()
  expect(heavyCommandWaitReason(policy, lowDynamicSwapFree, 1)).toBeNull()
  expect(heavyCommandWaitReason(policy, retainedColdSwap, policy.maxConcurrent)).toBe('capacity')

  // Warn (2) and critical (4) kernel VM pressure wait with 'swap'.
  expect(heavyCommandWaitReason(policy, { ...healthyBaseline, vmPressureLevel: 2 }, 0)).toBe('swap')
  expect(heavyCommandWaitReason(policy, { ...healthyBaseline, vmPressureLevel: 2 }, 1)).toBe('swap')
  expect(heavyCommandWaitReason(policy, { ...healthyBaseline, vmPressureLevel: 4 }, 0)).toBe('swap')

  // Without kernel VM pressure (Linux or macOS sysctl failure / legacy sample), swap-byte guards apply.
  expect(heavyCommandWaitReason(policy, legacyPressure, 0)).toBeNull()
  expect(
    heavyCommandWaitReason(policy, { ...healthyBaseline, vmPressureLevel: null }, 0)
  ).toBeNull()
  expect(heavyCommandWaitReason(policy, { ...retainedColdSwap, vmPressureLevel: null }, 0)).toBe(
    'swap'
  )
  expect(
    heavyCommandWaitReason(policy, { ...retainedColdSwap, vmPressureLevel: undefined }, 0)
  ).toBe('swap')
  expect(heavyCommandWaitReason(policy, { ...lowDynamicSwapFree, vmPressureLevel: null }, 0)).toBe(
    'swap'
  )
  expect(
    heavyCommandWaitReason(policy, { ...lowDynamicSwapFree, vmPressureLevel: undefined }, 1)
  ).toBe('swap')
})

it('derives the default policy from constrained container memory instead of host RAM', async () => {
  const GIB = 1024 ** 3
  const original = Object.getOwnPropertyDescriptor(process, 'constrainedMemory')
  const setConstrainedMemory = (fn: () => number | undefined) => {
    Object.defineProperty(process, 'constrainedMemory', {
      configurable: true,
      writable: true,
      value: fn
    })
  }
  try {
    setConstrainedMemory(() => undefined)
    expect(effectiveHostTotalMemoryBytes(64 * GIB, 2 * GIB)).toBe(2 * GIB)
    expect(effectiveHostTotalMemoryBytes(64 * GIB, 0)).toBe(64 * GIB)
    expect(effectiveHostTotalMemoryBytes(64 * GIB, undefined)).toBe(64 * GIB)
    expect(effectiveHostTotalMemoryBytes(64 * GIB, 128 * GIB)).toBe(64 * GIB)

    setConstrainedMemory(() => 2 * GIB)
    expect(unknownHeavyCommandPressure().totalMemoryBytes).toBe(2 * GIB)

    const root = await mkdtemp(join(tmpdir(), 'orca-heavy-container-'))
    directories.push(root)
    const directory = join(root, 'queue')
    const queue = await HeavyCommandQueue.open({
      directory,
      database: join(directory, 'queue.sqlite'),
      policy: join(directory, 'settings', 'policy.json')
    })
    queues.push(queue)

    expect(queue.status().policy).toMatchObject({
      maxConcurrent: 1,
      minimumAvailableMemoryBytes: 512 * 1024 ** 2,
      nodeHeapMiB: 512
    })

    await queue.samplePressure(async () => ({
      ...unknownHeavyCommandPressure(),
      totalMemoryBytes: 2 * GIB,
      availableMemoryBytes: 1 * GIB,
      freeDiskBytes: 100 * GIB,
      // ast-grep-ignore: test-no-wall-clock -- Queue staleness compares against real SQLite timestamps.
      collectedAt: Date.now()
    }))
    const lease = await queue.enqueue({
      owner: await readHeavyCommandOwner(),
      kind: 'test',
      label: 'container test',
      cwd: directory
    })
    expect((await queue.admit(lease)).admitted).toBe(true)
  } finally {
    if (original) {
      Object.defineProperty(process, 'constrainedMemory', original)
    } else {
      Reflect.deleteProperty(process, 'constrainedMemory')
    }
  }
})

it.skipIf(process.platform === 'win32')(
  'preserves explicit NODE_OPTIONS across POSIX heavy-command shims and Unix headless launchers',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-heavy-shim-node-opts-'))
    directories.push(root)
    const binDir = join(root, 'bin')
    const shimDir = join(root, 'heavy-command-shims', 'v5')
    await mkdir(binDir, { recursive: true })
    await mkdir(shimDir, { recursive: true })

    const realVitest = join(binDir, 'vitest')
    await writeFile(realVitest, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const cliEntry = join(root, 'cli-entry.cjs')
    await writeFile(
      cliEntry,
      'process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), nodeOptions: process.env.NODE_OPTIONS ?? null, orcaNodeOptions: process.env.ORCA_NODE_OPTIONS ?? null, orcaNodeRepl: process.env.ORCA_NODE_REPL_EXTERNAL_MODULE ?? null }))\n'
    )

    const nodeLauncher = join(root, 'orca-node-launcher')
    await writeFile(nodeLauncher, buildUnixCliLauncher(process.execPath, cliEntry, root, 'node'), {
      mode: 0o755
    })
    const legacyUnsetOnlyLauncher = join(root, 'orca-legacy-launcher')
    await writeFile(
      legacyUnsetOnlyLauncher,
      `#!/bin/sh\nset -eu\nunset NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE\nexec "${process.execPath}" "${cliEntry}" "$@"\n`,
      { mode: 0o755 }
    )

    for (const [name, launcher] of [
      ['node-launcher', nodeLauncher],
      ['legacy-unset-only', legacyUnsetOnlyLauncher]
    ] as const) {
      const shim = join(shimDir, `vitest-${name}`)
      await writeFile(shim, posixHeavyCommandShim('vitest', launcher, realVitest), { mode: 0o755 })
      await chmod(shim, 0o755)

      const withExplicit = spawnSync(shim, ['run'], {
        env: {
          PATH: `${shimDir}:${binDir}:/usr/bin:/bin`,
          NODE_OPTIONS: '--require ./preload.js --max-old-space-size=1536',
          NODE_REPL_EXTERNAL_MODULE: './repl.js'
        },
        encoding: 'utf8'
      })
      expect(withExplicit.status).toBe(0)
      const captured = JSON.parse(withExplicit.stdout) as {
        argv: string[]
        nodeOptions: string | null
        orcaNodeOptions: string | null
        orcaNodeRepl: string | null
      }
      expect(captured.argv).toEqual(['work', 'wrap', '--', realVitest, 'run'])
      expect(captured.nodeOptions).toBeNull()
      expect(captured.orcaNodeOptions).toBe('--require ./preload.js --max-old-space-size=1536')
      expect(captured.orcaNodeRepl).toBe('./repl.js')

      const preloadOnly = spawnSync(shim, ['run'], {
        env: {
          PATH: `${shimDir}:${binDir}:/usr/bin:/bin`,
          NODE_OPTIONS: '--require ./preload.js'
        },
        encoding: 'utf8'
      })
      expect(preloadOnly.status).toBe(0)
      const capturedPreload = JSON.parse(preloadOnly.stdout) as {
        nodeOptions: string | null
        orcaNodeOptions: string | null
      }
      expect(capturedPreload.nodeOptions).toBeNull()
      expect(capturedPreload.orcaNodeOptions).toBe('--require ./preload.js')

      const withoutNodeOptions = spawnSync(shim, ['run'], {
        env: {
          PATH: `${shimDir}:${binDir}:/usr/bin:/bin`,
          ORCA_NODE_OPTIONS: '--require ./stale.js'
        },
        encoding: 'utf8'
      })
      expect(withoutNodeOptions.status).toBe(0)
      const capturedCleared = JSON.parse(withoutNodeOptions.stdout) as {
        orcaNodeOptions: string | null
      }
      expect(capturedCleared.orcaNodeOptions).toBe('')
    }
  }
)
