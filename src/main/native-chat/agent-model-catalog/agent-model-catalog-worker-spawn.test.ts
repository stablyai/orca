import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as treeKill from '../../git/command-runner/process-capture/spawned-command-tree-kill'
import { terminateProviderProcessTree } from '../../provider-process/provider-process-teardown'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import { createWorkerThreadChildProcessTestEntry } from '../../worker-thread-child-process/worker-thread-child-process-worker.test-fixtures'
import {
  AgentModelCatalogProbeError,
  runAgentModelCatalogListing
} from './agent-model-catalog-probe-runner'
import { modelCatalogWorkerSpawner } from './agent-model-catalog-worker-spawn'

const STAND_IN_ECHO = `
let input = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => { input += chunk })
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({
    arg: process.argv[1],
    cwd: process.cwd(),
    env: process.env.ORCA_LISTING_TEST,
    stdin: input
  }))
})
`

const STAND_IN_WAIT = `
process.stdout.write(String(process.pid) + '\\n')
setTimeout(() => process.exit(0), 60_000)
`

describe('modelCatalogWorkerSpawner', () => {
  let entry: Awaited<ReturnType<typeof createWorkerThreadChildProcessTestEntry>>

  beforeAll(async () => {
    entry = await createWorkerThreadChildProcessTestEntry()
  }, 60_000)

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  afterAll(async () => {
    await entry.dispose()
  })

  it('on win32 runs a real stand-in listing on the worker and returns undefined off Windows', async () => {
    expect(modelCatalogWorkerSpawner('linux')).toBeUndefined()
    expect(modelCatalogWorkerSpawner('darwin')).toBeUndefined()

    const workers: Worker[] = []
    const host = new workerProcesses.WorkerThreadChildProcessHost(() => {
      const worker = new Worker(entry.entryPath)
      workers.push(worker)
      return worker
    })
    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '')
    vi.spyOn(workerProcesses, 'canSpawnOnWorkerThread').mockImplementation(() => host.available())
    const workerSpawn = vi
      .spyOn(workerProcesses, 'spawnProcessOnWorkerThread')
      .mockImplementation((spec) => host.spawn(spec))

    const workDir = await mkdtemp(join(tmpdir(), 'orca-listing-worker-'))
    try {
      const stdout = await runAgentModelCatalogListing(
        {
          command: process.execPath,
          args: ['-e', STAND_IN_ECHO, 'list-models'],
          cwd: workDir,
          stdin: '{"request":"models"}\n'
        },
        {
          site: 'test-model-catalog-probe',
          platform: 'win32',
          inheritedEnv: { ...process.env, ORCA_LISTING_TEST: 'worker-ok' }
        }
      )
      expect(workerSpawn).toHaveBeenCalledTimes(1)
      expect(JSON.parse(stdout)).toEqual({
        arg: 'list-models',
        cwd: await realpath(workDir),
        env: 'worker-ok',
        stdin: '{"request":"models"}\n'
      })
    } finally {
      await Promise.all(workers.map((w) => w.terminate()))
      await rm(workDir, { recursive: true, force: true })
    }
  })

  it('fails the listing at once and asks endAbandonedWorkerChild to end the stand-in when the worker is lost', async () => {
    const workers: Worker[] = []
    const host = new workerProcesses.WorkerThreadChildProcessHost(() => {
      const worker = new Worker(entry.entryPath)
      workers.push(worker)
      return worker
    })
    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '')
    vi.spyOn(workerProcesses, 'canSpawnOnWorkerThread').mockImplementation(() => host.available())
    vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread').mockImplementation((spec) =>
      host.spawn(spec)
    )
    const endAbandoned = vi.spyOn(treeKill, 'endAbandonedWorkerChild')

    let standInPid = 0
    let terminated = false
    try {
      const listing = runAgentModelCatalogListing(
        {
          command: process.execPath,
          args: ['-e', STAND_IN_WAIT]
        },
        {
          site: 'test-model-catalog-probe',
          platform: 'win32',
          timeoutMs: null,
          onOutput: (chunk) => {
            const parsed = Number.parseInt(chunk.trim(), 10)
            if (!terminated && Number.isInteger(parsed) && parsed > 0) {
              standInPid = parsed
              terminated = true
              void workers.at(-1)?.terminate()
            }
          }
        }
      )

      const error = await listing.catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(AgentModelCatalogProbeError)
      expect(error).toMatchObject({ reason: 'exit', providerOutcomeLost: true })
      expect(standInPid).toBeGreaterThan(0)
      expect(endAbandoned).toHaveBeenCalledTimes(1)
      expect(endAbandoned.mock.calls[0]?.[0]).toMatchObject({ pid: standInPid })
      if (process.platform === 'win32') {
        await vi.waitFor(
          () => {
            expect(() => process.kill(standInPid, 0)).toThrow()
          },
          { timeout: 10_000 }
        )
      }
    } finally {
      if (standInPid > 0) {
        try {
          process.kill(standInPid, 'SIGKILL')
        } catch {}
      }
      await Promise.all(workers.map((w) => w.terminate()))
    }
  })

  it('retires numeric identity after worker loss so Windows teardown skips PID-only taskkill', async () => {
    const worker = new workerProcesses.WorkerThreadChildProcess(1, () => true)
    vi.stubEnv('ORCA_CHILD_PROCESS_WORKER_DISABLED', '')
    vi.spyOn(workerProcesses, 'canSpawnOnWorkerThread').mockReturnValue(true)
    vi.spyOn(workerProcesses, 'spawnProcessOnWorkerThread').mockReturnValue(worker)
    vi.spyOn(treeKill, 'endAbandonedWorkerChild').mockImplementation(() => {})
    const killTree = vi.spyOn(treeKill, 'killSpawnedCommandTree').mockResolvedValue()
    const child = modelCatalogWorkerSpawner('win32')!({ program: 'cli', args: [] })
    worker.receive({ type: 'spawn', id: 1, pid: 4242, creationTimeMs: 123 })
    worker.receive({
      type: 'error',
      id: 1,
      error: { message: 'lost', code: workerProcesses.WORKER_CHILD_ABANDONED_CODE }
    })
    const terminateWindowsTree = vi.fn(async () => true)
    const verdict = await terminateProviderProcessTree(child, {
      site: 'test-model-catalog-probe',
      platform: 'win32',
      terminateWindowsTree
    })
    expect(verdict).toBe('unverifiable')
    expect(terminateWindowsTree).not.toHaveBeenCalled()
    expect(killTree).toHaveBeenCalledWith(worker)
  })
})
