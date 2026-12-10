import { afterEach, expect, it } from 'vitest'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { spawnProcess } from '@orca/process-host'
import { defaultHeavyCommandPolicy } from '../../shared/host-workloads/heavy-command-policy'
import { HeavyCommandQueue } from './heavy-command-queue'
import { readHeavyCommandOwner } from './heavy-command-owner'
import { unknownHeavyCommandPressure } from './heavy-command-pressure'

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
    collectedAt: Date.now()
  }))
  return { directory, queue }
}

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
  const deadline = Date.now() + 10_000
  while ((await readdir(directory)).filter((name) => name.endsWith('.ready')).length < 6) {
    if (Date.now() > deadline) {
      throw new Error('Workers did not enter the queue')
    }
    await delay(20)
  }
  expect(queue.status().jobs.map((job) => job.position)).toEqual([1, 2, 3, 4, 5, 6])
  await writeFile(join(directory, 'go'), '')
  await all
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
  expect(queue.inheritedLease(first)).toBe(false)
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
