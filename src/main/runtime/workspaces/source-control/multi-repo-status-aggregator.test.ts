import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import { discoverNestedGitRoots } from './nested-git-root-discovery'
import { collectMultiRepoWorkspaceStatus } from './multi-repo-status-aggregator'

const execFileAsync = promisify(execFile)

async function initGitRepo(dir: string, branch: string, file: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  await execFileAsync('git', ['init', '-b', branch], { cwd: dir })
  await execFileAsync('git', ['config', 'user.email', 'test@orca.local'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.name', 'Orca Test'], { cwd: dir })
  await fs.writeFile(path.join(dir, file), 'initial\n', 'utf8')
  await execFileAsync('git', ['add', '.'], { cwd: dir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir })
}

describe('multi-repo Source Control & nested .git discovery', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('invalidates a reviewed gitlink when an already modified nested HEAD advances', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-gitlink-'))
    tempDirs.push(root)
    const parent = path.join(root, 'repo')
    const child = path.join(parent, 'child')
    await initGitRepo(parent, 'main', 'parent.txt')
    await initGitRepo(child, 'main', 'child.txt')
    await execFileAsync('git', ['add', 'child'], { cwd: parent })
    await execFileAsync('git', ['commit', '-m', 'record gitlink'], { cwd: parent })
    const advance = async () => {
      await execFileAsync('git', ['commit', '--allow-empty', '-m', 'advance'], { cwd: child })
      const snapshot = await collectMultiRepoWorkspaceStatus({
        workspaceRoot: root,
        discoveryOptions: { maxDepth: 1 }
      })
      return snapshot.repositories.find((repo) => repo.relativePath === 'repo')?.statusToken
    }
    const first = await advance()
    const second = await advance()
    expect(first).toBeTruthy()
    expect(second).toBeTruthy()
    expect(second).not.toBe(first)
  })

  it('distinguishes a missing upstream from a confirmed zero ahead count', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-upstream-'))
    tempDirs.push(root)
    await initGitRepo(root, 'main', 'file.txt')
    await execFileAsync('git', ['config', 'branch.main.remote', '.'], { cwd: root })
    await execFileAsync('git', ['config', 'branch.main.merge', 'refs/heads/base'], { cwd: root })
    const read = async () =>
      (await collectMultiRepoWorkspaceStatus({ workspaceRoot: root })).repositories[0]

    expect(await read()).toMatchObject({ upstream: 'base', ahead: 0, upstreamCompared: false })
    await execFileAsync('git', ['branch', 'base'], { cwd: root })
    expect(await read()).toMatchObject({ upstream: 'base', ahead: 0, upstreamCompared: true })
  })

  it('checks separate Git storage against the anchor grant or recorded companion identity', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-storage-'))
    tempDirs.push(root)
    const workspaceRoot = path.join(root, 'workspace')
    const sourcePath = path.join(workspaceRoot, 'source')
    const checkoutPath = path.join(workspaceRoot, 'task')
    const storage = path.join(root, 'storage')
    await initGitRepo(sourcePath, 'main', 'file.txt')
    await execFileAsync('git', ['init', '--separate-git-dir', storage], { cwd: sourcePath })
    await execFileAsync('git', ['worktree', 'add', '-b', 'topic', checkoutPath], {
      cwd: sourcePath
    })
    const read = async (authorizedRoots: string[], gitdirPath?: string) =>
      (
        await collectMultiRepoWorkspaceStatus({
          workspaceRoot,
          explicitMembers: [
            {
              memberId: 'anchor',
              kind: 'git',
              displayName: 'Source',
              relativePath: 'task',
              gitdirPath,
              sourcePath,
              checkoutPath
            }
          ],
          discoveryOptions: { authorizedRoots },
          discoverNested: false,
          includeStatusTokens: false
        })
      ).repositories[0]
    const workspace = await fs.realpath(workspaceRoot)
    expect((await read([workspace]))?.error).toMatch(/outside authorized workspace roots/)
    expect(await read([workspace, await fs.realpath(storage)])).toMatchObject({ branch: 'topic' })

    const { stdout } = await execFileAsync('git', ['rev-parse', '--absolute-git-dir'], {
      cwd: checkoutPath
    })
    const gitdirPath = stdout.trim()
    expect(await read([workspace], gitdirPath)).toMatchObject({ branch: 'topic' })
    const other = path.join(root, 'other')
    await initGitRepo(other, 'main', 'other.txt')
    await fs.writeFile(path.join(gitdirPath, 'commondir'), `${path.join(other, '.git')}\n`)
    expect((await read([workspace], gitdirPath))?.error).toMatch(/checkout has been replaced/)
  })

  it('retains both rename paths without consuming the following porcelain record', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-rename-'))
    tempDirs.push(root)
    const member = path.join(root, 'member')
    await initGitRepo(member, 'main', 'old name.txt')
    await execFileAsync('git', ['mv', 'old name.txt', 'new name.txt'], { cwd: member })
    await fs.writeFile(path.join(member, 'extra.txt'), 'extra')

    const status = await collectMultiRepoWorkspaceStatus({ workspaceRoot: root })
    expect(status.repositories[0]?.changes).toMatchObject([
      { path: 'new name.txt', oldPath: 'old name.txt', indexStatus: 'R' },
      { path: 'extra.txt', untracked: true }
    ])
  })

  it('discovers nested repos + linked worktrees, skips node_modules & ignored paths, and aggregates status', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-multirepo-sc-'))
    tempDirs.push(root)

    // Root folder itself is a git repo containing two nested independent repos + ignored repo + node_modules repo.
    await initGitRepo(root, 'master', 'root.txt')
    await fs.writeFile(
      path.join(root, '.gitignore'),
      'my-space-be/\nmy-space-fe/\nlinked-lib/\nvendor/\nnode_modules/\n',
      'utf8'
    )
    await execFileAsync('git', ['add', '.gitignore'], { cwd: root })
    await execFileAsync('git', ['commit', '-m', 'ignore nested repos'], { cwd: root })
    const beDir = path.join(root, 'my-space-be')
    const feDir = path.join(root, 'my-space-fe')
    const ignoredDir = path.join(root, 'vendor', 'ignored-repo')
    const nmRepoDir = path.join(root, 'node_modules', 'some-pkg')

    await initGitRepo(beDir, 'feat-be', 'api.ts')
    await initGitRepo(feDir, 'feat-fe', 'app.tsx')
    await initGitRepo(ignoredDir, 'main', 'v.txt')
    await initGitRepo(nmRepoDir, 'main', 'pkg.json')

    // Create a linked worktree inside the workspace to verify `.git` file detection.
    const externalOrigin = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-wt-origin-'))
    tempDirs.push(externalOrigin)
    await initGitRepo(externalOrigin, 'main', 'lib.ts')
    const linkedWtDir = path.join(root, 'linked-lib')
    await execFileAsync('git', ['worktree', 'add', '-b', 'feat-lib', linkedWtDir], {
      cwd: externalOrigin
    })

    const discovered = await discoverNestedGitRoots(root, {
      maxDepth: 2,
      ignoreRelativePaths: ['vendor/ignored-repo']
    })

    expect(discovered.map((d) => [d.relativePath, d.isWorktreeOrSubmodule])).toEqual([
      ['.', false],
      ['linked-lib', true],
      ['my-space-be', false],
      ['my-space-fe', false]
    ])

    // Stage 1 change in be, leave 1 untracked in fe, modify 1 in linked-lib
    await fs.writeFile(path.join(beDir, 'api.ts'), 'updated\n', 'utf8')
    await execFileAsync('git', ['add', 'api.ts'], { cwd: beDir })
    await fs.writeFile(path.join(feDir, 'new file.tsx'), 'export {}\n', 'utf8')
    await fs.writeFile(path.join(linkedWtDir, 'lib.ts'), 'changed\n', 'utf8')

    const snapshot = await collectMultiRepoWorkspaceStatus({
      workspaceRoot: root,
      discoveryOptions: { maxDepth: 2, ignoreRelativePaths: ['vendor/ignored-repo'] }
    })

    expect(snapshot.totalChangedFiles).toBe(3)
    const byRel = new Map(snapshot.repositories.map((r) => [r.relativePath, r]))
    expect(byRel.get('my-space-be')?.branch).toBe('feat-be')
    expect(byRel.get('my-space-be')?.changes).toEqual([
      {
        path: 'api.ts',
        indexStatus: 'M',
        worktreeStatus: '.',
        staged: true,
        unstaged: false,
        untracked: false
      }
    ])
    expect(byRel.get('my-space-fe')?.changes).toEqual([
      {
        path: 'new file.tsx',
        indexStatus: '?',
        worktreeStatus: '?',
        staged: false,
        unstaged: true,
        untracked: true
      }
    ])
    expect(byRel.get('linked-lib')?.branch).toBe('feat-lib')
    expect(byRel.get('linked-lib')?.changes[0]?.unstaged).toBe(true)
  })
})
