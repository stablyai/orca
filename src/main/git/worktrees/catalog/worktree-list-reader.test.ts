import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listRegisteredWorktreeCatalog } from '../../../workspaces/catalog/worktree-catalog-scan-availability'
import { inspectGitRepoForRegistrationAsync } from '../../repositories/discovery/repo-detection'
import { readWorktreeList } from './worktree-list-reader'
import { areWorktreePathsEqual } from './worktree-path-comparison'

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  }).trim()
}

function initSeparatedDotGitRepo(coreWorktreeValue?: string) {
  const root = makeTempDir('orca-core-worktree-')
  const meta = join(root, 'git', 'vault-tracker')
  const vault = join(root, 'vault')
  mkdirSync(meta, { recursive: true })
  mkdirSync(vault, { recursive: true })
  git(meta, ['init'])
  git(meta, ['config', 'core.worktree', coreWorktreeValue ?? vault])
  writeFileSync(join(vault, '.git'), `gitdir: ${join(meta, '.git').replace(/\\/g, '/')}\n`, 'utf8')
  writeFileSync(join(vault, 'note.md'), 'hello\n', 'utf8')
  git(vault, ['add', 'note.md'])
  git(vault, ['commit', '-m', 'init'])
  return { root, meta, vault }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('core.worktree with separated gitdir (#30726)', () => {
  it('normalizes the main worktree path to the configured working tree instead of the metadata parent', async () => {
    const { vault } = initSeparatedDotGitRepo()

    const worktrees = await readWorktreeList(vault)
    const main = worktrees.find((wt) => wt.isMainWorktree)
    expect(main).toBeDefined()
    expect(areWorktreePathsEqual(main!.path, vault)).toBe(true)
    expect(main!.isBare).toBe(false)

    const catalog = await listRegisteredWorktreeCatalog(vault)
    expect(catalog.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, vault))).toBe(
      true
    )

    const info = await inspectGitRepoForRegistrationAsync(vault)
    expect(info.isRepo).toBe(true)
    expect(areWorktreePathsEqual(info.rootPath, vault)).toBe(true)
    expect(info.mainRepoPath).toBeNull()
  })

  it('keeps linked worktrees separate and resolves mainRepoPath to core.worktree', async () => {
    const { root, vault } = initSeparatedDotGitRepo()
    const linked = join(root, 'linked')
    git(vault, ['worktree', 'add', '-b', 'wt-branch', linked])

    const fromMain = await readWorktreeList(vault)
    expect(fromMain.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, vault))).toBe(
      true
    )
    expect(
      fromMain.some((wt) => !wt.isMainWorktree && areWorktreePathsEqual(wt.path, linked))
    ).toBe(true)

    const fromLinked = await readWorktreeList(linked)
    expect(
      fromLinked.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, linked))
    ).toBe(false)

    const info = await inspectGitRepoForRegistrationAsync(linked)
    expect(info.isRepo).toBe(true)
    expect(areWorktreePathsEqual(info.rootPath, linked)).toBe(true)
    expect(info.mainRepoPath).not.toBeNull()
    expect(areWorktreePathsEqual(info.mainRepoPath!, vault)).toBe(true)
  })

  it('resolves relative core.worktree against commonDir when inspecting a linked worktree', async () => {
    const { root, vault } = initSeparatedDotGitRepo('../../../vault')
    const linked = join(root, 'linked-rel')
    git(vault, ['worktree', 'add', '-b', 'rel-branch', linked])

    const info = await inspectGitRepoForRegistrationAsync(linked)
    expect(info.isRepo).toBe(true)
    expect(areWorktreePathsEqual(info.rootPath, linked)).toBe(true)
    expect(info.mainRepoPath).not.toBeNull()
    expect(areWorktreePathsEqual(info.mainRepoPath!, vault)).toBe(true)
  })

  it('normalizes non-.git separate gitdir with core.worktree as non-bare working tree', async () => {
    const root = makeTempDir('orca-sep-gitdir-')
    const gitDir = join(root, 'meta', 'vault.git')
    const vault = join(root, 'vault')
    mkdirSync(join(root, 'meta'), { recursive: true })
    mkdirSync(vault, { recursive: true })
    git(vault, ['init', `--separate-git-dir=${gitDir}`])
    git(vault, ['config', 'core.worktree', vault])
    writeFileSync(join(vault, 'note.md'), 'hello\n', 'utf8')
    git(vault, ['add', 'note.md'])
    git(vault, ['commit', '-m', 'init'])

    const worktrees = await readWorktreeList(vault)
    const main = worktrees.find((wt) => wt.isMainWorktree)
    expect(main).toBeDefined()
    expect(areWorktreePathsEqual(main!.path, vault)).toBe(true)
    expect(main!.isBare).toBe(false)

    const catalog = await listRegisteredWorktreeCatalog(vault)
    expect(catalog.some((wt) => wt.isMainWorktree && areWorktreePathsEqual(wt.path, vault))).toBe(
      true
    )
  })
})
