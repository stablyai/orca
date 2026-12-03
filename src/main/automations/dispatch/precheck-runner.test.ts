import { spawn, type SpawnOptions } from 'node:child_process'
import type * as ChildProcessModule from 'node:child_process'
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { childProcessHasExited } from '@orca/process-host/process-tree-termination'
import { runAutomationPrecheck } from './precheck-runner'

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof ChildProcessModule>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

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
const ROOT = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(ORPHAN)}], { stdio: "inherit" }).unref()`

async function startPrecheckWithOrphan(): Promise<{
  result: ReturnType<typeof runAutomationPrecheck>
}> {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stub only serves runLocalPrecheck's (command, options) overload.
  vi.mocked(spawn).mockImplementationOnce(((_command: string, options: SpawnOptions) =>
    realSpawn(process.execPath, ['-e', ROOT], { ...options, shell: false })) as typeof spawn)
  const result = runAutomationPrecheck({
    precheck: { command: 'start /b npm run dev', timeoutSeconds: 5 },
    target: { type: 'local', cwd: process.cwd() }
  })
  const root = vi.mocked(spawn).mock.results[0].value
  if (!root.stdout) {
    throw new Error('precheck spawned without an output pipe')
  }
  const [pidChunk] = await once(root.stdout, 'data')
  orphanPid = Number(String(pidChunk).trim())
  if (!childProcessHasExited(root)) {
    await once(root, 'exit')
  }
  return { result }
}

it('times out a Windows precheck whose shell exited while an orphan holds its output pipes', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const { result } = await startPrecheckWithOrphan()

  vi.advanceTimersByTime(5000)

  await expect(result).resolves.toMatchObject({
    exitCode: null,
    timedOut: true,
    error: 'Precheck timed out after 5s.'
  })
})

it.skipIf(process.platform === 'win32')(
  'keeps waiting for the POSIX group kill when an orphan ignores SIGTERM',
  async () => {
    const { result } = await startPrecheckWithOrphan()
    let settled = false
    void result.then(() => {
      settled = true
    })

    vi.advanceTimersByTime(5000)
    for (let turn = 0; turn < 10; turn++) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(settled).toBe(false)

    vi.advanceTimersByTime(2000)
    await expect(result).resolves.toMatchObject({ timedOut: true })
  }
)
