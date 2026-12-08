import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import {
  WORKER_CHILD_ABANDONED_CODE,
  WorkerThreadChildProcess,
  WorkerThreadChildProcessHost
} from '../../worker-thread-child-process/worker-thread-child-process'
import { createWorkerThreadChildProcessTestEntry } from '../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import { gitStreamStdout } from './git-stream-stdout'

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntilDead(pid: number, timeoutMs = 5_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!pidAlive(pid)) {
      return true
    }
    await new Promise((r) => setTimeout(r, 50))
  }
  return !pidAlive(pid)
}

const describePosix = process.platform === 'win32' ? describe.skip : describe

describePosix('gitStreamStdout on the POSIX process worker', () => {
  let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>
  let repoDir: string
  const workers: Worker[] = []

  const createWorkerHost = (): WorkerThreadChildProcessHost =>
    new WorkerThreadChildProcessHost(() => {
      const worker = new Worker(entry.entryPath)
      workers.push(worker)
      return worker
    })

  beforeAll(async () => {
    entry = await createWorkerThreadChildProcessTestEntry()
    repoDir = await mkdtemp(join(tmpdir(), 'orca-git-stream-worker-'))
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'ignore'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' })
    await writeFile(join(repoDir, 'tracked.txt'), 'hello\n')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repoDir, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' })
    await writeFile(join(repoDir, 'tracked.txt'), 'dirty\n')
    await writeFile(join(repoDir, 'untracked.txt'), 'new\n')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await Promise.all(workers.splice(0).map((worker) => worker.terminate()))
  })

  afterAll(async () => {
    await rm(repoDir, { recursive: true, force: true })
    await entry.dispose()
  })

  it('streams status on the worker with terminationBarrier and falls back to main when not ready', async () => {
    const host = createWorkerHost()
    expect(await host.whenReady()).toBe(true)

    const workerSpecs: Parameters<typeof workerProcesses.spawnProcessOnWorkerThread>[0][] = []
    vi.spyOn(workerProcesses, 'spawnWorkerReadyNow').mockReturnValue(true)
    vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread').mockImplementation((spec) => {
      workerSpecs.push(spec)
      return host.spawn(spec)
    })

    let workerOut = ''
    await gitStreamStdout(['status', '--porcelain=v2', '--branch'], {
      cwd: repoDir,
      onStdout: (chunk) => {
        workerOut += chunk
      }
    })
    expect(workerSpecs).toHaveLength(1)
    expect(workerSpecs[0]?.terminationBarrier).toBe(true)

    // When the worker is not ready, spawn falls back to main and produces identical output.
    vi.spyOn(workerProcesses, 'spawnWorkerReadyNow').mockReturnValue(false)
    let mainOut = ''
    await gitStreamStdout(['status', '--porcelain=v2', '--branch'], {
      cwd: repoDir,
      onStdout: (chunk) => {
        mainOut += chunk
      }
    })
    expect(workerSpecs).toHaveLength(1)
    expect(workerOut).toBe(mainOut)
    expect(workerOut).toContain('tracked.txt')
    expect(workerOut).toContain('untracked.txt')
  })

  it('kills the entire worker-owned POSIX group on abort and timeout', async () => {
    const host = createWorkerHost()
    expect(await host.whenReady()).toBe(true)

    vi.spyOn(workerProcesses, 'spawnWorkerReadyNow').mockReturnValue(true)
    vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread').mockImplementation((spec) =>
      host.spawn(spec)
    )

    // Abort kills both git and its grandchild process.
    const abortController = new AbortController()
    let grandchildPid = 0
    const abortPromise = gitStreamStdout(
      ['-c', 'alias.hold=!sleep 30 & echo GPID:$!; wait', 'hold'],
      {
        cwd: repoDir,
        signal: abortController.signal,
        onStdout: (chunk) => {
          const match = /GPID:(\d+)/.exec(chunk)
          if (match) {
            grandchildPid = Number(match[1])
            abortController.abort()
          }
        }
      }
    )
    await expect(abortPromise).rejects.toThrow()
    expect(grandchildPid).toBeGreaterThan(0)
    expect(await waitUntilDead(grandchildPid)).toBe(true)

    // Timeout also kills both git and its grandchild process.
    let timeoutGrandchildPid = 0
    const timeoutPromise = gitStreamStdout(
      ['-c', 'alias.hold=!sleep 30 & echo GPID:$!; wait', 'hold'],
      {
        cwd: repoDir,
        timeoutMs: 400,
        onStdout: (chunk) => {
          const match = /GPID:(\d+)/.exec(chunk)
          if (match) {
            timeoutGrandchildPid = Number(match[1])
          }
        }
      }
    )
    await expect(timeoutPromise).rejects.toThrow(/timed out/i)
    expect(timeoutGrandchildPid).toBeGreaterThan(0)
    expect(await waitUntilDead(timeoutGrandchildPid)).toBe(true)
  })

  it('recovers and kills the orphaned POSIX group when the worker dies mid-stream', async () => {
    const host = createWorkerHost()
    expect(await host.whenReady()).toBe(true)

    vi.spyOn(workerProcesses, 'spawnWorkerReadyNow').mockImplementation(() => host.isReady())
    vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread').mockImplementation((spec) =>
      host.spawn(spec)
    )

    let grandchildPid = 0
    let killTriggered = false
    const streamPromise = gitStreamStdout(
      ['-c', 'alias.hold=!sleep 30 & echo GPID:$!; wait', 'hold'],
      {
        cwd: repoDir,
        onStdout: (chunk) => {
          const match = /GPID:(\d+)/.exec(chunk)
          if (match && !killTriggered) {
            killTriggered = true
            grandchildPid = Number(match[1])
            void workers.at(-1)?.terminate()
          }
        }
      }
    )

    await expect(streamPromise).rejects.toMatchObject({ code: WORKER_CHILD_ABANDONED_CODE })
    expect(grandchildPid).toBeGreaterThan(0)
    expect(await waitUntilDead(grandchildPid)).toBe(true)

    // Subsequent status read succeeds cleanly (falls back to main while worker restarts).
    let recovered = ''
    await gitStreamStdout(['status', '--porcelain=v2', '--branch'], {
      cwd: repoDir,
      onStdout: (chunk) => {
        recovered += chunk
      }
    })
    expect(recovered).toContain('tracked.txt')
  })

  it('releases admission on group-stop-unverified only once closed (both event orders)', async () => {
    // Order 1: group-stop-unverified arrives BEFORE close — admission stays held until close.
    const heldChild = new WorkerThreadChildProcess(1, () => true)
    let stopping = true
    const { attachGitStreamChildTermination } = await import('./git-stream-child-spawn')
    const heldLifecycle = attachGitStreamChildTermination(
      { child: heldChild, ownedGroupChild: null, ownedWorkerGroupChild: heldChild },
      () => stopping
    )
    let heldResolved = false
    void heldLifecycle.terminated.then(() => {
      heldResolved = true
    })
    heldChild.receive({ type: 'spawn', id: 1, pid: 999_998 })
    heldChild.receive({ type: 'group-stop-unverified', id: 1 })
    await Promise.resolve()
    expect(heldResolved).toBe(false)
    heldChild.receive({ type: 'close', id: 1, code: null, signal: 'SIGKILL', retained: true })
    await heldLifecycle.terminated
    expect(heldResolved).toBe(true)

    // Order 2: close arrives BEFORE group-stop-unverified — admission releases when unverified arrives.
    const fakeChild = new WorkerThreadChildProcess(2, () => true)
    const spawned = Promise.withResolvers<void>()
    vi.spyOn(workerProcesses, 'spawnWorkerReadyNow').mockReturnValue(true)
    vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread').mockImplementation(() => {
      queueMicrotask(() => spawned.resolve())
      return fakeChild
    })

    const streamPromise = gitStreamStdout(['status', '--porcelain=v2'], {
      cwd: repoDir,
      onStdout: () => true
    })

    await spawned.promise
    fakeChild.receive({ type: 'spawn', id: 2, pid: 999_999 })
    fakeChild.receive({ type: 'stdout', id: 2, chunk: new Uint8Array(Buffer.from('1 .M ...\n')) })
    const result = await streamPromise
    expect(result.stoppedEarly).toBe(true)
    expect(fakeChild.ownedGroupStopping).toBe(true)

    fakeChild.receive({ type: 'close', id: 2, code: null, signal: 'SIGKILL', retained: true })
    fakeChild.receive({ type: 'group-stop-unverified', id: 2 })

    vi.spyOn(workerProcesses, 'spawnWorkerReadyNow').mockReturnValue(false)
    let out = ''
    await gitStreamStdout(['status', '--porcelain=v2', '--branch'], {
      cwd: repoDir,
      onStdout: (chunk) => {
        out += chunk
      }
    })
    expect(out).toContain('tracked.txt')
  })
})
