// Perf contract (STA-32883 / #76730):
// On Windows, checking a WSL workspace's Git lock and accepted checkout marker before terminal
// teardown or archive hook launch must combine both checks into a single `wsl.exe` invocation
// instead of spawning two sequential WSL commands per removal (200 extra launches across 100
// removals). Reverts fail these exact literal spawn ceilings.
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'
import { toWindowsWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import type * as WorkspaceHooks from '../../workspace-hooks/hooks'
import { runRegisteredArchiveHook } from '../../ipc/worktrees/removal/registered-local-worktree-preflight'
import { captureAcceptedCheckoutGuard } from './worktree-removal-gitdir-identity'
import { checkRegistrationBeforeTeardown } from './worktree-removal-lock'

const execFileAsync = promisify(execFile)
const DISTRO = 'Ubuntu'

const wslState = vi.hoisted(() => ({
  spawnCount: 0
}))

vi.mock('@orca/process-host', () => ({
  runProcess: async (request: { program: string; args?: readonly string[] }) => {
    const args = request.args ?? []
    expect(request.program.toLowerCase()).toMatch(/wsl\.exe$/)
    expect(args.slice(0, 5)).toEqual(['-d', DISTRO, '--exec', 'sh', '-c'])
    wslState.spawnCount += 1
    const script = args[5] ?? ''
    try {
      const { stdout, stderr } = await execFileAsync('sh', ['-c', script], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024
      })
      return { code: 0, stdout, stderr, timedOut: false }
    } catch (error: unknown) {
      const code =
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        typeof error.code === 'number'
          ? error.code
          : 1
      const stdout =
        typeof error === 'object' &&
        error !== null &&
        'stdout' in error &&
        typeof error.stdout === 'string'
          ? error.stdout
          : ''
      const stderr =
        typeof error === 'object' &&
        error !== null &&
        'stderr' in error &&
        typeof error.stderr === 'string'
          ? error.stderr
          : ''
      return { code, stdout, stderr, timedOut: false }
    }
  }
}))

vi.mock('../../workspace-hooks/hooks', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceHooks>()
  return {
    ...actual,
    runHook: async (...args: Parameters<typeof WorkspaceHooks.runHook>) => {
      await args[5]?.verifyCheckout?.()
      return { success: true, output: '', exitCode: 0 }
    }
  }
})

let scratchDir = ''
let repoLinuxPath = ''
let repoUncPath = ''
let repo: Repo

async function git(args: string[], cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', args, { cwd })
  return stdout.trim()
}

async function createWorktree(name: string): Promise<{
  linuxPath: string
  uncPath: string
  info: GitWorktreeInfo
}> {
  const linuxPath = join(scratchDir, name)
  await git(['worktree', 'add', '-q', linuxPath, '-b', name], repoLinuxPath)
  const head = await git(['rev-parse', 'HEAD'], linuxPath)
  const uncPath = toWindowsWslUncPath(linuxPath, DISTRO)
  return {
    linuxPath,
    uncPath,
    info: {
      path: uncPath,
      head,
      branch: `refs/heads/${name}`,
      isBare: false,
      isMainWorktree: false
    }
  }
}

// Executes the real WSL Linux shell scripts (`stat -c`) via native `sh`, which requires GNU/BusyBox stat.
describe.runIf(process.platform === 'linux')(
  'WSL worktree removal lock check perf contract',
  () => {
    beforeEach(async () => {
      wslState.spawnCount = 0
      vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
      scratchDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-wsl-lock-perf-')))
      repoLinuxPath = join(scratchDir, 'repo')
      await mkdir(repoLinuxPath)
      await git(['init', '-q', '-b', 'main'], repoLinuxPath)
      await git(['config', 'user.email', 'perf@example.invalid'], repoLinuxPath)
      await git(['config', 'user.name', 'Perf'], repoLinuxPath)
      await writeFile(join(repoLinuxPath, 'seed.txt'), 'seed\n')
      await git(['add', '-A'], repoLinuxPath)
      await git(['commit', '-qm', 'seed'], repoLinuxPath)
      repoUncPath = toWindowsWslUncPath(repoLinuxPath, DISTRO)
      repo = { id: 'repo-wsl', path: repoUncPath, displayName: 'repo', badgeColor: '', addedAt: 0 }
    })

    afterEach(async () => {
      vi.unstubAllGlobals()
      await rm(scratchDir, { recursive: true, force: true })
    })
    it('checks lock and accepted marker in 1 wsl.exe spawn per removal at N=1, N=10, and N=100', async () => {
      const wt = await createWorktree('wt-single')
      const guard = await captureAcceptedCheckoutGuard(wt.uncPath, { wslDistro: DISTRO })

      for (const [count, expectedSpawns] of [
        [1, 1],
        [10, 10],
        [100, 100]
      ] as const) {
        wslState.spawnCount = 0
        for (let i = 0; i < count; i += 1) {
          const result = await checkRegistrationBeforeTeardown(repo, wt.info, guard, {
            wslDistro: DISTRO
          })
          expect(result.locked).not.toBe(true)
        }
        expect(wslState.spawnCount, `wsl.exe spawns for ${count} removals`).toBe(expectedSpawns)
      }
    })

    it('verifies archive hook lock and marker without a separate trailing wsl.exe marker spawn', async () => {
      const wt = await createWorktree('wt-archive')
      const guard = await captureAcceptedCheckoutGuard(wt.uncPath, {
        wslDistro: DISTRO,
        recognizeAnnexLink: true
      })

      wslState.spawnCount = 0
      await runRegisteredArchiveHook({
        repo,
        registeredWorktree: wt.info,
        worktreeId: `${repo.id}::${wt.uncPath}`,
        localOptions: { wslDistro: DISTRO },
        hooks: { scripts: { archive: 'echo archive' } },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stubbed runHook does not read projectStore.
        projectStore: {} as never,
        allowFailure: false,
        checkoutGuard: guard
      })

      // 1 spawn for captureAcceptedCheckoutGuard + 1 combined spawn for lock & marker check.
      expect(wslState.spawnCount).toBe(2)
    })
  }
)
