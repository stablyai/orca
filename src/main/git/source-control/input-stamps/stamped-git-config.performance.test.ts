// Perf contract (#52024): each linked worktree previously ran its own `git config --list --show-origin -z`
// (and ran twice whenever an unlisted system config file appeared in `--show-origin`), thrashing
// the 256-entry worktree cache on repos with hundreds of worktrees.
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { readStampedGitConfig } from './stamped-git-config'
import { readGitConfigEnvironment } from './stamped-git-config-environment'
import * as stamps from './worktree-diff-stamp'
import {
  countConfigListSpawns,
  git,
  settleWrites,
  stubGitConfigFixtureEnvironment
} from './stamped-git-config.test-fixture'

const roots: string[] = []

async function createRepoWithWorktrees(
  linkedCount: number
): Promise<{ root: string; repoPath: string; worktrees: string[] }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-stamped-git-config-perf-')))
  roots.push(root)
  const repoPath = join(root, 'repo')
  git(root, 'init', '--quiet', '--template=', repoPath)
  git(repoPath, 'config', 'user.email', 'test@example.com')
  git(repoPath, 'config', 'user.name', 'Test User')
  git(repoPath, 'config', 'core.untrackedcache', 'true')
  await writeFile(join(repoPath, 'README.md'), 'hello\n')
  git(repoPath, 'add', 'README.md')
  git(repoPath, 'commit', '--quiet', '-m', 'init')
  const worktrees = [repoPath]
  for (let i = 0; i < linkedCount; i += 1) {
    const wt = join(root, `wt-${i}`)
    git(repoPath, 'worktree', 'add', '--quiet', '--detach', wt)
    worktrees.push(wt)
  }
  return { root, repoPath, worktrees }
}

beforeEach(async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'orca-git-config-env-')))
  roots.push(root)
  const globalCfg = join(root, 'global.gitconfig')
  await writeFile(globalCfg, '')
  stubGitConfigFixtureEnvironment(root, globalCfg)
  vi.useFakeTimers({ shouldAdvanceTime: true })
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

describe('readStampedGitConfig fleet sharing and system-config stamping', () => {
  it('does not cache attributes from an environment that changed during shared reuse', async () => {
    const { repoPath, worktrees } = await createRepoWithWorktrees(1)
    const linked = worktrees[1]!
    const home = process.env.HOME!
    git(repoPath, 'config', 'core.attributesFile', '~/fixture-attributes')
    settleWrites()
    const environment = readGitConfigEnvironment(repoPath, process.env, process.platform)
    expect(environment?.allowRepoSharing).toBe(true)
    expect(readGitConfigEnvironment(linked, process.env, process.platform)?.key).toBe(
      environment?.key
    )
    const countSpawns = countConfigListSpawns()
    const expected = join(home, 'fixture-attributes')
    expect((await readStampedGitConfig(repoPath, {}))?.attributeFiles).toContain(expected)
    expect(countSpawns()).toBe(1)

    const { promise: stampStarted, resolve: markStarted } = Promise.withResolvers<void>()
    const { promise: resumeStamp, resolve: resume } = Promise.withResolvers<void>()
    const realStamp = stamps.readHostFilesStamp
    vi.spyOn(stamps, 'readHostFilesStamp').mockImplementationOnce(async (files) => {
      markStarted()
      await resumeStamp
      return realStamp(files)
    })
    const read = readStampedGitConfig(linked, {})
    await stampStarted
    vi.stubEnv('HOME', join(home, 'different-home'))
    vi.stubEnv('XDG_CONFIG_HOME', join(home, 'different-xdg'))
    resume()
    expect(await read).toBeNull()
    expect(countSpawns()).toBe(1)
    // Keep the alternate home through completion to exercise rejection before the restored read.
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_CONFIG_HOME', home)
    expect((await readStampedGitConfig(linked, {}))?.attributeFiles).toContain(expected)
    expect(countSpawns()).toBe(1)
  })

  it('shares repo config across linked worktrees with a single git config spawn', async () => {
    const { root, worktrees } = await createRepoWithWorktrees(5)
    const globalCfg = join(root, 'global.gitconfig')
    await writeFile(globalCfg, '[core]\n\tfscache = true\n')
    settleWrites()
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalCfg)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')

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
    settleWrites()
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalCfg)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', undefined)
    vi.stubEnv('GIT_CONFIG_SYSTEM', undefined)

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
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalCfg)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')

    git(repoPath, 'config', 'extensions.worktreeConfig', 'true')
    git(linked, 'config', '--worktree', 'status.showUntrackedFiles', 'no')
    settleWrites()

    const mainCfg = await readStampedGitConfig(repoPath, {})
    const linkedCfg = await readStampedGitConfig(linked, {})
    expect(mainCfg?.values.get('status.showuntrackedfiles')).toBeUndefined()
    expect(linkedCfg?.values.get('status.showuntrackedfiles')).toBe('no')
  })

  it('does not share repo config across worktrees when includeIf rules exist', async () => {
    const { root, repoPath } = await createRepoWithWorktrees(0)
    const linked = join(root, 'wt-special')
    git(repoPath, 'worktree', 'add', '--quiet', '-b', 'special', linked)
    const overrideCfg = join(root, 'override.gitconfig')
    const globalCfg = join(root, 'global.gitconfig')
    await writeFile(overrideCfg, '[status]\n\tshowUntrackedFiles = no\n')
    await writeFile(
      globalCfg,
      `[includeIf "onbranch:special"]\n\tpath = ${overrideCfg.replaceAll('\\', '/')}\n`
    )
    settleWrites()
    vi.stubEnv('GIT_CONFIG_GLOBAL', globalCfg)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')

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
    settleWrites()
    vi.stubEnv('GIT_CONFIG_GLOBAL', 'rel.gitconfig')

    const mainCfg = await readStampedGitConfig(repoPath, {})
    const linkedCfg = await readStampedGitConfig(linked, {})
    expect(mainCfg?.values.get('status.showuntrackedfiles')).toBeUndefined()
    expect(linkedCfg?.values.get('status.showuntrackedfiles')).toBe('no')
  })
})
