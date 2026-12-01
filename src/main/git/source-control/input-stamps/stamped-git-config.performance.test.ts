// Perf contract (#52024): each linked worktree previously ran its own `git config --list --show-origin -z`
// (and ran twice whenever an unlisted system config file appeared in `--show-origin`), thrashing
// the 256-entry worktree cache on repos with hundreds of worktrees.
import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { readStampedGitConfig } from './stamped-git-config'

const roots: string[] = []
const savedEnv: Record<string, string | undefined> = {}

function setEnv(key: string, value: string | undefined): void {
  if (!(key in savedEnv)) {
    savedEnv[key] = process.env[key]
  }
  if (value === undefined) {
    delete process.env[key]
  } else {
    process.env[key] = value
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()
}

function settleStampClock(): void {
  // Advance past real wall-clock timestamps written during synchronous git setup (notably slower on Windows CI).
  vi.setSystemTime(Math.max(Date.now(), vi.getRealSystemTime()) + 5_000)
}

async function createRepoWithWorktrees(
  linkedCount: number
): Promise<{ root: string; repoPath: string; worktrees: string[] }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-stamped-git-config-perf-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  execFileSync('git', ['init', '--quiet', '--template=', repoPath])
  git(repoPath, ['config', 'user.email', 'test@example.com'])
  git(repoPath, ['config', 'user.name', 'Test User'])
  git(repoPath, ['config', 'core.untrackedcache', 'true'])
  await writeFile(join(repoPath, 'README.md'), 'hello\n')
  git(repoPath, ['add', 'README.md'])
  git(repoPath, ['commit', '--quiet', '-m', 'init'])
  const worktrees = [repoPath]
  for (let i = 0; i < linkedCount; i += 1) {
    const wt = join(root, `wt-${i}`)
    git(repoPath, ['worktree', 'add', '--quiet', '--detach', wt])
    worktrees.push(wt)
  }
  return { root, repoPath, worktrees }
}

function countConfigListSpawns(): () => number {
  const original = gitRunner.gitExecFileAsync
  let spawns = 0
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
    if (args[0] === 'config' && args.includes('--list')) {
      spawns += 1
    }
    return original(args, options)
  })
  return () => spawns
}

beforeEach(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-git-config-env-')))
  roots.push(root)
  const globalCfg = join(root, 'global.gitconfig')
  await writeFile(globalCfg, '')
  setEnv('HOME', root)
  setEnv('XDG_CONFIG_HOME', root)
  setEnv('GIT_CONFIG_GLOBAL', globalCfg)
  setEnv('GIT_CONFIG_NOSYSTEM', '1')
  // Default Windows lookup partitions executable identity and discovery by worktree.
  // This sharing fixture assumes libuv honors the opt-out, which is unverified on native Windows.
  setEnv('NoDefaultCurrentDirectoryInExePath', '1')
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
    delete savedEnv[key]
  }
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('readStampedGitConfig fleet sharing and system-config stamping', () => {
  it('shares repo config across linked worktrees with a single git config spawn', async () => {
    const { root, worktrees } = await createRepoWithWorktrees(5)
    const globalCfg = join(root, 'global.gitconfig')
    await writeFile(globalCfg, '[core]\n\tfscache = true\n')
    settleStampClock()
    setEnv('GIT_CONFIG_GLOBAL', globalCfg)
    setEnv('GIT_CONFIG_NOSYSTEM', '1')

    const getSpawns = countConfigListSpawns()

    const results = await Promise.all(worktrees.map((wt) => readStampedGitConfig(wt, {})))
    for (const cfg of results) {
      expect(cfg?.values.get('core.untrackedcache')).toBe('true')
    }
    for (const wt of worktrees) {
      const cfg = await readStampedGitConfig(wt, {})
      expect(cfg?.values.get('core.untrackedcache')).toBe('true')
    }

    expect(getSpawns()).toBe(1)
  })

  it('pre-stamps discovered system config files across concurrent cold-start worktrees and subsequent repos', async () => {
    const repoA = await createRepoWithWorktrees(5)
    const repoB = await createRepoWithWorktrees(0)
    const globalCfg = join(repoA.root, 'global.gitconfig')
    const systemCfg = join(repoA.root, 'system.gitconfig')
    await writeFile(globalCfg, '')
    await writeFile(systemCfg, '[core]\n\tautocrlf = false\n')
    settleStampClock()
    setEnv('GIT_CONFIG_GLOBAL', globalCfg)
    setEnv('GIT_CONFIG_NOSYSTEM', undefined)
    setEnv('GIT_CONFIG_SYSTEM', undefined)

    const original = gitRunner.gitExecFileAsync
    let repoASpawns = 0
    let repoBSpawns = 0
    vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
      // The only system origin in this fixture is the synthetic one below.
      const result = await original(args, {
        ...options,
        env: { ...process.env, ...options.env, GIT_CONFIG_NOSYSTEM: '1' }
      })
      if (args[0] === 'config' && args.includes('--list')) {
        if (options?.cwd === repoB.repoPath) {
          repoBSpawns += 1
        } else {
          repoASpawns += 1
        }
        return {
          ...result,
          stdout: `system\0file:${systemCfg}\0core.autocrlf\nfalse\0${result.stdout}`
        }
      }
      return result
    })

    // Cold-start concurrent burst: 1st read discovers systemCfg, 2nd stamps it & fills shared cache, rest reuse.
    const repoAResults = await Promise.all(
      repoA.worktrees.map((wt) => readStampedGitConfig(wt, {}))
    )
    for (const cfg of repoAResults) {
      expect(cfg?.values.get('core.untrackedcache')).toBe('true')
    }
    expect(repoASpawns).toBe(2)

    // Repo B stamps the already-discovered system config before its first read, so two reads spawn Git once.
    const first = await readStampedGitConfig(repoB.repoPath, {})
    const second = await readStampedGitConfig(repoB.repoPath, {})
    expect(first?.values.get('core.untrackedcache')).toBe('true')
    expect(second?.values.get('core.untrackedcache')).toBe('true')
    expect(repoBSpawns).toBe(1)
  })

  it('does not reuse shared repo config when a linked worktree defines config.worktree', async () => {
    const { root, repoPath, worktrees } = await createRepoWithWorktrees(1)
    const linked = worktrees[1]!
    const globalCfg = join(root, 'global.gitconfig')
    await writeFile(globalCfg, '')
    setEnv('GIT_CONFIG_GLOBAL', globalCfg)
    setEnv('GIT_CONFIG_NOSYSTEM', '1')

    git(repoPath, ['config', 'extensions.worktreeConfig', 'true'])
    git(linked, ['config', '--worktree', 'status.showUntrackedFiles', 'no'])
    settleStampClock()

    const mainCfg = await readStampedGitConfig(repoPath, {})
    const linkedCfg = await readStampedGitConfig(linked, {})
    expect(mainCfg?.values.get('status.showuntrackedfiles')).toBeUndefined()
    expect(linkedCfg?.values.get('status.showuntrackedfiles')).toBe('no')
  })

  it('does not share repo config across worktrees when includeIf rules exist', async () => {
    const { root, repoPath } = await createRepoWithWorktrees(0)
    const linked = join(root, 'wt-special')
    git(repoPath, ['worktree', 'add', '--quiet', '-b', 'special', linked])
    const overrideCfg = join(root, 'override.gitconfig')
    const globalCfg = join(root, 'global.gitconfig')
    await writeFile(overrideCfg, '[status]\n\tshowUntrackedFiles = no\n')
    await writeFile(
      globalCfg,
      `[includeIf "onbranch:special"]\n\tpath = ${overrideCfg.replaceAll('\\', '/')}\n`
    )
    settleStampClock()
    setEnv('GIT_CONFIG_GLOBAL', globalCfg)
    setEnv('GIT_CONFIG_NOSYSTEM', '1')

    const mainCfg = await readStampedGitConfig(repoPath, {})
    const linkedCfg = await readStampedGitConfig(linked, {})
    expect(mainCfg?.values.get('status.showuntrackedfiles')).toBeUndefined()
    expect(linkedCfg?.values.get('status.showuntrackedfiles')).toBe('no')
  })

  it('does not share repo config across worktrees when GIT_CONFIG_GLOBAL is relative', async () => {
    const { repoPath, worktrees } = await createRepoWithWorktrees(1)
    const linked = worktrees[1]!
    await writeFile(join(repoPath, 'rel.gitconfig'), '')
    await writeFile(join(linked, 'rel.gitconfig'), '[status]\n\tshowUntrackedFiles = no\n')
    settleStampClock()
    setEnv('GIT_CONFIG_GLOBAL', 'rel.gitconfig')
    setEnv('GIT_CONFIG_NOSYSTEM', '1')

    const mainCfg = await readStampedGitConfig(repoPath, {})
    const linkedCfg = await readStampedGitConfig(linked, {})
    expect(mainCfg?.values.get('status.showuntrackedfiles')).toBeUndefined()
    expect(linkedCfg?.values.get('status.showuntrackedfiles')).toBe('no')
  })
})
