import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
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

  it('reads only the named repositories inside the folder, never one outside it', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-selection-'))
    tempDirs.push(base)
    const root = path.join(base, 'folder')
    const named = path.join(root, 'named')
    const outside = path.join(base, 'outside')
    const link = path.join(root, 'link')
    await initGitRepo(named, 'main', 'a.txt')
    await initGitRepo(path.join(root, 'other'), 'main', 'b.txt')
    await initGitRepo(outside, 'main', 'c.txt')
    await fs.symlink(outside, link, 'junction')
    const alias = path.join(root, 'alias')
    await fs.symlink(path.join(root, 'other'), alias, 'junction')

    const { repositories } = await collectMultiRepoWorkspaceStatus({
      workspaceRoot: root,
      onlyRepositories: [named, outside, link, alias].map((rootPath) => ({ rootPath }))
    })
    expect(repositories.map((repo) => repo.rootPath)).toEqual([named])

    const unlessGitState = repositories[0]?.gitState
    const readIfMoved = () =>
      collectMultiRepoWorkspaceStatus({
        workspaceRoot: root,
        onlyRepositories: [{ rootPath: named, unlessGitState }]
      })
    expect((await readIfMoved()).repositories).toEqual([])
    await execFileAsync('git', ['commit', '--allow-empty', '-m', 'next'], { cwd: named })
    expect((await readIfMoved()).repositories).toHaveLength(1)
  })
})
