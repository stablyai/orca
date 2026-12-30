import { runProcess } from '@orca/process-host'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { readStatusPorcelain } from '../source-control/status/status-porcelain-stream'
import { assertWorktreeCleanForRemoval } from '../worktrees/removal/worktree-removal-preflight'

const unpluggedStatus = `
  const { spawn } = require('node:child_process')
  spawn(process.execPath, ['-e', 'setTimeout(() => process.stdout.write(" M dirty.txt\\\\n"), 4500)'], {
    cwd: require('node:os').tmpdir(), detached: true, stdio: ['ignore', 1, 'ignore'], windowsHide: true
  }).unref()
`

describe.skipIf(process.platform !== 'win32')('Windows Git status with an inherited pipe', () => {
  installRealWorkerThreadChildProcesses()
  beforeAll(() => {
    vi.spyOn(workerProcesses, 'canSpawnOnWorkerThread').mockReturnValue(true)
    vi.spyOn(workerProcesses, 'whenSpawnWorkerReady').mockResolvedValue(true)
  })
  afterAll(() => {
    vi.restoreAllMocks()
  })

  it('refuses removal on incomplete stdout and refreshes the status view using fresh pipes', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-git-incomplete-status-'))
    try {
      expect((await runProcess({ program: 'git', args: ['init', '--quiet'], cwd })).code).toBe(0)
      await writeFile(join(cwd, 'dirty.txt'), 'uncommitted data\n')
      vi.mocked(workerProcesses.canSpawnOnWorkerThread).mockReturnValue(true)
      vi.mocked(workerProcesses.whenSpawnWorkerReady).mockResolvedValue(true)
      const spawn = vi.mocked(workerProcesses.spawnProcessOnWorkerThread)
      const run = spawn.getMockImplementation()
      if (!run) {
        throw new Error('expected the real process-worker fixture')
      }
      let holdNextStatus = true
      spawn.mockImplementation((spec) => {
        if (holdNextStatus && spec.args.includes('status')) {
          holdNextStatus = false
          return run({ ...spec, program: process.execPath, args: ['-e', unpluggedStatus] })
        }
        return run(spec)
      })
      await expect(assertWorktreeCleanForRemoval(cwd)).rejects.toMatchObject({
        code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE'
      })

      holdNextStatus = true
      const status = await readStatusPorcelain(cwd, { includeIgnored: true }, 100, [])
      expect(status.error).toBeUndefined()
      expect(status.parser.entries.map((entry) => entry.path)).toEqual(['dirty.txt'])
    } finally {
      await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  })
})
