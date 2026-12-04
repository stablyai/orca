import { runProcess } from '@orca/process-host'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import * as workerProcesses from '../../worker-thread-child-process/worker-thread-child-process'
import { installRealWorkerThreadChildProcesses } from '../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { gitExecFileAsync } from './git-exec-file'
import { gitOptionalLocksDisabledEnv } from './git-environment/git-process-env'
import { gitStreamStdout } from './git-stream-stdout'

const monitor = `
const { spawn } = require('node:child_process')
const marker = require('node:path').resolve('.git', 'pipe-holder-ready')
const child = spawn(process.execPath, ['-e', ${JSON.stringify(`
  const fs = require('node:fs')
  const marker = process.argv[1]
  fs.writeFileSync(marker, '')
  const timer = setInterval(() => {
    if (!fs.existsSync(marker)) {
      clearInterval(timer)
    }
  }, 50)
  setTimeout(() => clearInterval(timer), 15_000).unref()
`)}, marker], {
  cwd: require('node:os').tmpdir(), detached: true, stdio: ['ignore', 'ignore', 2], windowsHide: true
})
child.unref()
process.stdout.write('test-clock\\0/\\0')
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

  it.each(['streamed', 'buffered'] as const)(
    'returns complete %s status while another process keeps stderr open',
    async (mode) => {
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
          `core.fsmonitor=${shellPath(process.execPath)} ${shellPath(script)}`,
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
        } else {
          ;({ stdout } = await gitExecFileAsync(args, options))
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
})
