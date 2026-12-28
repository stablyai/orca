import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { runAutomationPrecheck } from './precheck-runner'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

vi.mock('../../ssh/targets/ssh-target-registry', () => ({ getSshConnectionManager: vi.fn() }))

const { spawn: realSpawn } = await vi.importActual<typeof ChildProcessModule>('node:child_process')
const originalPlatform = process.platform
let orphanPid: number | null = null

afterEach(() => {
  vi.mocked(spawn).mockClear()
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.useRealTimers()
  if (orphanPid) {
    try {
      process.kill(orphanPid, 'SIGKILL')
    } catch {
      /* already gone */
    }
    orphanPid = null
  }
})

// Like `start /b`: the shell exits at once while a background child that ignores SIGTERM keeps its output pipes.
const ORPHAN =
  'process.on("SIGTERM", () => {}); console.log(process.pid); setInterval(() => {}, 1000)'
const spawnOrphan = (options: SpawnOptions): string =>
  `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(ORPHAN)}], ${JSON.stringify(options)})`
// detached: on Windows a child outlives its parent only when detached; on POSIX it would leave the group.
const ROOTS = {
  'holds-pipes': `${spawnOrphan({ stdio: 'inherit', detached: originalPlatform === 'win32' })}.unref()`,
  'own-session': `${spawnOrphan({ stdio: 'inherit', detached: true })}.unref()`,
  // The root holds the pipes until SIGTERM ends it; the orphan stays in its group.
  'released-pipes': `${spawnOrphan({ stdio: ['ignore', 'pipe', 'ignore'] })}.stdout.pipe(process.stdout); setInterval(() => {}, 1000)`,
  // The orphan's launcher exits, so taskkill's parent-pid walk from the live root cannot reach it.
  'reparented-orphan': `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(
    `${spawnOrphan({ stdio: 'inherit', detached: true })}.unref()`
  )}], { stdio: "inherit" }).unref(); setInterval(() => {}, 1000)`
}

async function startPrecheckWithOrphan(orphan: keyof typeof ROOTS = 'holds-pipes'): Promise<{
  result: ReturnType<typeof runAutomationPrecheck>
  root: ChildProcess
}> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const spawned = new Promise<ChildProcess>((resolveSpawned) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub only serves runLocalPrecheck's (command, options) overload.
    vi.mocked(spawn).mockImplementationOnce(((_command: string, options: SpawnOptions) => {
      const child = realSpawn(process.execPath, ['-e', ROOTS[orphan]], {
        ...options,
        shell: false
      })
      resolveSpawned(child)
      return child
    }) as typeof spawn)
  })
  const result = runAutomationPrecheck({
    precheck: { command: 'start /b npm run dev', timeoutSeconds: 5 },
    target: { type: 'local', cwd: process.cwd() }
  })
  const root = await spawned
  if (!root.stdout) {
    throw new Error('precheck spawned without an output pipe')
  }
  const [pidChunk] = await once(root.stdout, 'data')
  orphanPid = Number(String(pidChunk).trim())
  if (
    orphan !== 'released-pipes' &&
    orphan !== 'reparented-orphan' &&
    !childProcessHasExited(root)
  ) {
    await once(root, 'exit')
  }
  return { result, root }
}

async function flushTurns(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

// The SIGKILL grace runs on the fake clock; the group-quiescence probes after it run on real time.
function passKillGrace(): void {
  vi.advanceTimersByTime(2000)
  vi.useRealTimers()
}

it.skipIf(process.platform === 'win32')(
  'keeps waiting for the POSIX group kill when an orphan ignores SIGTERM',
  async () => {
    const { result } = await startPrecheckWithOrphan()
    let settled = false
    void result.then(() => {
      settled = true
    })

    vi.advanceTimersByTime(5000)
    await flushTurns()
    expect(settled).toBe(false)

    passKillGrace()
    await expect(result).resolves.toMatchObject({ timedOut: true })
  }
)

it('does not spawn a local precheck when its signal is already aborted', async () => {
  const controller = new AbortController()
  controller.abort(new Error('removed'))

  const result = await runAutomationPrecheck({
    precheck: { command: 'echo should-not-run', timeoutSeconds: 5 },
    target: { type: 'local', cwd: process.cwd() },
    signal: controller.signal
  })

  expect(result).toMatchObject({ exitCode: null, timedOut: false, error: 'removed' })
  expect(vi.mocked(spawn).mock.calls).toHaveLength(0)
})

it('kills a running local precheck without timing out when its signal aborts', async () => {
  const controller = new AbortController()
  const spawned = Promise.withResolvers<ChildProcess>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub only serves runLocalPrecheck's (command, options) overload.
  vi.mocked(spawn).mockImplementationOnce(((_command: string, options: SpawnOptions) => {
    const child = realSpawn(
      process.execPath,
      ['-e', 'console.log("ready"); setInterval(() => {}, 1000)'],
      {
        ...options,
        shell: false
      }
    )
    spawned.resolve(child)
    return child
  }) as typeof spawn)
  const result = runAutomationPrecheck({
    precheck: { command: 'sleep 10', timeoutSeconds: 10 },
    target: { type: 'local', cwd: process.cwd() },
    signal: controller.signal
  })
  const child = await spawned.promise
  orphanPid = child.pid ?? null
  await once(child.stdout!, 'data')

  controller.abort(new Error('removed'))

  await expect(result).resolves.toMatchObject({ exitCode: null, timedOut: false, error: 'removed' })
  await vi.waitFor(() => expect(childProcessHasExited(child)).toBe(true), { timeout: 5_000 })
})
