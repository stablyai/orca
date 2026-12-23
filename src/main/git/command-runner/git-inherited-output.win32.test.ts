import { runProcess } from '@orca/process-host'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { readStatusPorcelain } from '../source-control/status/status-porcelain-stream'
import { assertWorktreeCleanForRemoval } from '../worktrees/removal/worktree-removal-preflight'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from './git-exec-file'
import { gitOptionalLocksDisabledEnv } from './git-environment/git-process-env'
import { gitStreamStdout } from './git-stream-stdout'

const monitor = `
const { spawn } = require('node:child_process')
const marker = require('node:path').resolve('.git', 'pipe-holder-ready')
const child = spawn(process.execPath, ['-e', ${JSON.stringify(`
  const fs = require('node:fs')
  const marker = process.argv[1]
  const active = process.argv[2] === 'active'
  fs.writeFileSync(marker, '')
  const timer = setInterval(() => {
    if (!fs.existsSync(marker)) {
      clearInterval(timer)
    } else if (active) {
      process.stderr.write('late diagnostic\\n')
    }
  }, 250)
  process.stderr.on('error', () => clearInterval(timer))
  setTimeout(() => clearInterval(timer), 15_000).unref()
`)}, marker, process.argv[2]], {
  cwd: require('node:os').tmpdir(), detached: true, stdio: ['ignore', 'ignore', 2], windowsHide: true
})
child.unref()
process.stdout.write('test-clock\\0/\\0')
`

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

  it.each([
    { mode: 'streamed', worker: true, writer: 'silent' },
    { mode: 'buffered', worker: false, writer: 'silent' },
    { mode: 'buffered', worker: true, writer: 'active' },
    { mode: 'bytes', worker: true, writer: 'silent' }
  ] as const)(
    'returns complete $mode status with a $writer pipe holder (worker=$worker)',
    async ({ mode, worker, writer }) => {
      vi.mocked(workerProcesses.canSpawnOnWorkerThread).mockReturnValue(worker)
      vi.mocked(workerProcesses.whenSpawnWorkerReady).mockResolvedValue(worker)
      const cwd = await mkdtemp(join(tmpdir(), 'orca-git-pipe-'))
      try {
        const git = (args: string[]) => runProcess({ program: 'git', args, cwd })
        expect((await git(['init', '--quiet'])).code).toBe(0)
        await writeFile(join(cwd, 'tracked.txt'), 'tracked\n')
        expect((await git(['add', '--', 'tracked.txt'])).code).toBe(0)
        await writeFile(join(cwd, 'untracked.txt'), 'untracked\n')
        const script = join(cwd, 'monitor.cjs')
        await writeFile(script, monitor)
        expect((await git(['add', '--', 'monitor.cjs'])).code).toBe(0)
        const shellPath = (path: string): string => quotePosixShell(path.replaceAll('\\', '/'))
        const args = [
          '-c',
          `core.fsmonitor=${shellPath(process.execPath)} ${shellPath(script)} ${writer}`,
          '-c',
          'core.fsmonitorHookVersion=2',
          'status',
          '--porcelain=v1',
          '-z'
        ]
        const options = {
          cwd,
          admissionTier: 'status' as const,
          env: gitOptionalLocksDisabledEnv(),
          timeoutMsForTest: 6_000
        }
        let stdout = ''
        if (mode === 'streamed') {
          await gitStreamStdout(args, {
            ...options,
            onStdout: (chunk) => {
              stdout += chunk
            }
          })
        } else if (mode === 'bytes') {
          stdout = (await gitExecFileAsyncBuffer(args, options)).stdout.toString('utf8')
        } else {
          const result = await gitExecFileAsync(args, options)
          if (writer === 'active') {
            expect(result.stderr).toContain('late diagnostic\n')
          }
          stdout = result.stdout
        }
        await expect(stat(join(cwd, '.git', 'pipe-holder-ready'))).resolves.toBeDefined()
        expect(stdout).toBe('A  monitor.cjs\0A  tracked.txt\0?? untracked.txt\0')
      } finally {
        await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
    },
    // Exercise the real Windows worker, Git and the command timeout on the unfixed path.
    20_000
  )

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
