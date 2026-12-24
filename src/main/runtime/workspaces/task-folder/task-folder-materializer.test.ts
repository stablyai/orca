import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  attachTaskFolderMember,
  createTaskFolderWorkspace,
  detachTaskFolderMember,
  removeTaskFolderWorkspace
} from './task-folder-materializer'

const execFileAsync = promisify(execFile)

async function initRealGitRepo(
  repoDir: string,
  initialFiles: Record<string, string>
): Promise<void> {
  await fs.mkdir(repoDir, { recursive: true })
  await execFileAsync('git', ['init', '-b', 'main'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.email', 'test@orca.local'], { cwd: repoDir })
  await execFileAsync('git', ['config', 'user.name', 'Orca Test'], { cwd: repoDir })
  for (const [rel, content] of Object.entries(initialFiles)) {
    const full = path.join(repoDir, rel)
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(full, content, 'utf8')
  }
  await execFileAsync('git', ['add', '.'], { cwd: repoDir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: repoDir })
}

describe('TaskFolder materializer (real git)', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  async function makeSandbox(): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-task-folder-'))
    tempDirs.push(dir)
    return dir
  }

  it('creates multi-repo worktrees + folder link, copies worktree.include, supports attach/detach and removal', async () => {
    const root = await makeSandbox()
    const apiRepo = path.join(root, 'acme', 'api')
    const webRepo = path.join(root, 'acme', 'web')
    const lazyRepo = path.join(root, 'acme', 'sdk')
    const docsFolder = path.join(root, 'acme', 'docs')

    await initRealGitRepo(apiRepo, { 'README.md': 'api', '.gitignore': '.env.local\n' })
    await fs.writeFile(path.join(apiRepo, '.env.local'), 'PORT=4000\n', 'utf8')
    await initRealGitRepo(webRepo, { 'README.md': 'web' })
    await initRealGitRepo(lazyRepo, { 'README.md': 'sdk' })
    await fs.mkdir(docsFolder, { recursive: true })
    await fs.writeFile(path.join(docsFolder, 'guide.md'), '# Guide\n', 'utf8')

    const taskRoot = path.join(root, 'workspaces', 'feat-auth')
    const created = await createTaskFolderWorkspace({
      projectId: 'proj_acme',
      taskRootPath: taskRoot,
      branchName: 'feat-auth',
      members: [
        { memberId: 'm-api', displayName: 'api', kind: 'git', sourcePath: apiRepo },
        { memberId: 'm-web', displayName: 'web', kind: 'git', sourcePath: webRepo },
        { memberId: 'm-docs', displayName: 'docs', kind: 'folder', sourcePath: docsFolder }
      ],
      worktreeIncludeByMember: {
        'm-api': ['.env.local', 'README.md', '../escape.env']
      }
    })

    expect(created.members).toHaveLength(3)
    const apiCheckout = created.members.find((m) => m.memberId === 'm-api')!
    expect(await fs.readFile(path.join(apiCheckout.checkoutPath, '.env.local'), 'utf8')).toBe(
      'PORT=4000\n'
    )
    expect(await fs.readFile(path.join(apiCheckout.checkoutPath, 'README.md'), 'utf8')).toBe('api')

    // Dynamically attach lazy repo
    const withLazy = await attachTaskFolderMember(created, {
      memberId: 'm-sdk',
      displayName: 'sdk',
      kind: 'git',
      sourcePath: lazyRepo
    })
    expect(withLazy.members.map((m) => m.memberId)).toContain('m-sdk')

    // Dirty member refuses detach without force
    const sdkCheckout = withLazy.members.find((m) => m.memberId === 'm-sdk')!
    await fs.writeFile(path.join(sdkCheckout.checkoutPath, 'dirty.txt'), 'uncommitted', 'utf8')
    await expect(detachTaskFolderMember(withLazy, 'm-sdk')).rejects.toThrow(/dirty/i)

    // Detach with force succeeds
    const afterDetach = await detachTaskFolderMember(withLazy, 'm-sdk', { force: true })
    expect(afterDetach.members.map((m) => m.memberId)).not.toContain('m-sdk')

    // Full clean removal
    await removeTaskFolderWorkspace(afterDetach)
    await expect(fs.stat(taskRoot)).rejects.toThrow()
  })

  it('rolls back earlier member worktrees and branches when a later member fails', async () => {
    const root = await makeSandbox()
    const apiRepo = path.join(root, 'acme', 'api')
    const webRepo = path.join(root, 'acme', 'web')
    await initRealGitRepo(apiRepo, { 'README.md': 'api', '.gitignore': '.env.local\n' })
    await initRealGitRepo(webRepo, { 'README.md': 'web' })

    const taskRoot = path.join(root, 'workspaces', 'feat-broken')
    await expect(
      createTaskFolderWorkspace({
        projectId: 'proj_acme',
        taskRootPath: taskRoot,
        branchName: 'feat-broken',
        members: [
          { memberId: 'm-api', displayName: 'api', kind: 'git', sourcePath: apiRepo },
          {
            memberId: 'm-web',
            displayName: 'web',
            kind: 'git',
            sourcePath: webRepo,
            baseRef: 'refs/heads/does-not-exist'
          }
        ]
      })
    ).rejects.toThrow()

    // Task root and api's newly created branch must be completely rolled back.
    await expect(fs.stat(taskRoot)).rejects.toThrow()
    const { stdout: branches } = await execFileAsync('git', ['branch', '--list', 'feat-broken'], {
      cwd: apiRepo
    })
    expect(branches.trim()).toBe('')
  })

  it('copies worktree.include entries whose names start with .. while rejecting traversal', async () => {
    const root = await makeSandbox()
    const apiRepo = path.join(root, 'acme', 'api')
    await initRealGitRepo(apiRepo, {
      'README.md': 'api',
      '.gitignore': '..env\n..local/\n'
    })
    await fs.writeFile(path.join(apiRepo, '..env'), 'DOTDOT=1\n', 'utf8')
    await fs.mkdir(path.join(apiRepo, '..local'), { recursive: true })
    await fs.writeFile(path.join(apiRepo, '..local', 'settings.json'), '{"ok":true}\n', 'utf8')
    await fs.writeFile(path.join(root, 'acme', 'escape.env'), 'SECRET=1\n', 'utf8')

    const taskRoot = path.join(root, 'workspaces', 'feat-dotdot')
    const created = await createTaskFolderWorkspace({
      projectId: 'proj_acme',
      taskRootPath: taskRoot,
      branchName: 'feat-dotdot',
      forceMultiRepoLayout: true,
      members: [{ memberId: 'm-api', displayName: 'api', kind: 'git', sourcePath: apiRepo }],
      worktreeIncludeByMember: {
        'm-api': ['..env', '..local/settings.json', '../escape.env']
      }
    })

    const apiCheckout = created.members.find((m) => m.memberId === 'm-api')!
    expect(await fs.readFile(path.join(apiCheckout.checkoutPath, '..env'), 'utf8')).toBe(
      'DOTDOT=1\n'
    )
    expect(
      await fs.readFile(path.join(apiCheckout.checkoutPath, '..local', 'settings.json'), 'utf8')
    ).toBe('{"ok":true}\n')
    await expect(fs.lstat(path.join(apiCheckout.checkoutPath, 'escape.env'))).rejects.toMatchObject(
      { code: 'ENOENT' }
    )
    await expect(fs.lstat(path.join(taskRoot, 'escape.env'))).rejects.toMatchObject({
      code: 'ENOENT'
    })

    await removeTaskFolderWorkspace(created)
  })
})
