import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree
} from './project-worktree-companion-cleanup'
import { materializePlainFolderTaskFolder } from './plain-folder-task-folder'

const tempDirs: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function initGitRepo(repoPath: string): void {
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoPath, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@orca.local'], {
    cwd: repoPath,
    stdio: 'ignore'
  })
  execFileSync('git', ['config', 'user.name', 'Orca Test'], { cwd: repoPath, stdio: 'ignore' })
  execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repoPath, stdio: 'ignore' })
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
})

describe('plain-folder multi-repo TaskFolder lifecycle', () => {
  it('creates branches only for development members when the Git anchor is a reference', async () => {
    const root = await createTempDir('orca-selected-members-')
    const taskRoot = path.join(root, 'task')
    const repos = ['api', 'web', 'infra'].map((name) => path.join(root, name))
    const [api, web, infra] = repos
    for (const repoPath of repos) {
      await fs.mkdir(repoPath)
      initGitRepo(repoPath)
    }
    await fs.writeFile(path.join(api, 'contract.txt'), 'committed contract')
    execFileSync('git', ['add', 'contract.txt'], { cwd: api, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'add contract'], { cwd: api, stdio: 'ignore' })
    await fs.writeFile(path.join(api, 'contract.txt'), 'local edit')

    const workspace = await materializePlainFolderTaskFolder({
      plan: {
        projectId: 'project',
        anchor: {
          memberId: 'api',
          displayName: 'api',
          kind: 'git',
          sourcePath: api,
          segment: 'api',
          mode: 'reference'
        },
        companions: [
          { memberId: 'web', displayName: 'web', kind: 'git', sourcePath: web, segment: 'web' },
          {
            memberId: 'infra',
            displayName: 'infra',
            kind: 'git',
            sourcePath: infra,
            segment: 'infra',
            mode: 'exclude'
          }
        ]
      },
      taskRootPath: taskRoot,
      branchName: 'update-web'
    })

    expect(workspace.members.map(({ kind, branch }) => ({ kind, branch }))).toEqual([
      { kind: 'reference', branch: undefined },
      { kind: 'git', branch: 'update-web' }
    ])
    const listBranches = (cwd: string) =>
      execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd, encoding: 'utf8' })
        .trim()
        .split('\n')
    expect(repos.map(listBranches)).toEqual([['main'], ['main', 'update-web'], ['main']])
    expect(await fs.readFile(path.join(taskRoot, 'api', 'contract.txt'), 'utf8')).toBe(
      'committed contract'
    )
    await expect(fs.lstat(path.join(taskRoot, 'api', '.git'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    await expect(fs.lstat(path.join(taskRoot, 'infra'))).rejects.toMatchObject({ code: 'ENOENT' })

    await cleanupCompanionMembersForWorktree({
      taskFolderRoot: taskRoot,
      members: workspace.members,
      anchorCheckoutPath: '',
      deleteBranch: true
    })
    await expect(fs.lstat(taskRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(repos.map(listBranches)).toEqual([['main'], ['main'], ['main']])
    expect(await fs.readFile(path.join(api, 'contract.txt'), 'utf8')).toBe('local edit')
  })

  it('materializes aligned worktrees + loose root symlinks and tears down safely without harming parent files', async () => {
    const parentRoot = await createTempDir('orca-plain-parent-')
    const taskRoot = path.join(await createTempDir('orca-plain-task-'), 'feat-billing')
    const apiPath = path.join(parentRoot, 'api')
    const webPath = path.join(parentRoot, 'web')
    await fs.mkdir(apiPath, { recursive: true })
    await fs.mkdir(webPath, { recursive: true })
    initGitRepo(apiPath)
    initGitRepo(webPath)
    const composePath = path.join(parentRoot, 'docker-compose.yml')
    await fs.writeFile(composePath, 'version: "3.9"\n', 'utf8')

    const materialized = await materializePlainFolderTaskFolder({
      plan: {
        projectId: 'proj-acme',
        anchor: {
          memberId: 'member-anchor',
          displayName: 'acme-platform',
          kind: 'folder',
          sourcePath: parentRoot,
          segment: 'acme-platform'
        },
        companions: [
          {
            memberId: 'member-api',
            displayName: 'api',
            kind: 'git',
            sourcePath: apiPath,
            segment: 'api'
          },
          {
            memberId: 'member-web',
            displayName: 'web',
            kind: 'git',
            sourcePath: webPath,
            segment: 'web'
          }
        ]
      },
      taskRootPath: taskRoot,
      branchName: 'feat/billing'
    })

    expect(materialized.members).toHaveLength(2)
    expect(materialized.linkedRootEntries).toEqual(['docker-compose.yml'])

    const apiCheckout = path.join(taskRoot, 'api')
    const webCheckout = path.join(taskRoot, 'web')
    const apiBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: apiCheckout,
      encoding: 'utf8'
    }).trim()
    const webBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: webCheckout,
      encoding: 'utf8'
    }).trim()
    expect(apiBranch).toBe('feat/billing')
    expect(webBranch).toBe('feat/billing')

    const linkedComposeStat = await fs.lstat(path.join(taskRoot, 'docker-compose.yml'))
    expect(
      linkedComposeStat.isSymbolicLink() ||
        (process.platform === 'win32' && linkedComposeStat.isFile())
    ).toBe(true)
    expect(await fs.readFile(path.join(taskRoot, 'docker-compose.yml'), 'utf8')).toBe(
      'version: "3.9"\n'
    )

    // Dirty check blocks removal when a Git member has uncommitted changes.
    await fs.writeFile(path.join(apiCheckout, 'dirty.txt'), 'uncommitted\n', 'utf8')
    await expect(
      assertCompanionMembersCleanForRemoval({
        members: materialized.members,
        anchorCheckoutPath: ''
      })
    ).rejects.toThrow(/uncommitted changes/i)

    await fs.rm(path.join(apiCheckout, 'dirty.txt'))
    await assertCompanionMembersCleanForRemoval({
      members: materialized.members,
      anchorCheckoutPath: ''
    })

    // Cleanup removes worktrees, unlinks loose root symlinks, and preserves parent-folder files.
    await cleanupCompanionMembersForWorktree({
      taskFolderRoot: taskRoot,
      members: materialized.members,
      anchorCheckoutPath: '',
      deleteBranch: true
    })

    await expect(fs.lstat(taskRoot)).rejects.toThrow()
    const parentCompose = await fs.readFile(composePath, 'utf8')
    expect(parentCompose).toBe('version: "3.9"\n')
  })

  it('preserves a companion branch pushed to its own upstream when not merged into base', async () => {
    const parentRoot = await createTempDir('orca-plain-parent-upstream-')
    const originPath = path.join(await createTempDir('orca-plain-origin-'), 'api.git')
    const taskRoot = path.join(await createTempDir('orca-plain-task-upstream-'), 'feat-unmerged')
    const apiPath = path.join(parentRoot, 'api')
    await fs.mkdir(apiPath, { recursive: true })
    initGitRepo(apiPath)
    execFileSync('git', ['init', '-q', '--bare', originPath], { stdio: 'ignore' })
    execFileSync('git', ['remote', 'add', 'origin', originPath], { cwd: apiPath, stdio: 'ignore' })
    execFileSync('git', ['push', '-q', '-u', 'origin', 'main'], { cwd: apiPath, stdio: 'ignore' })
    execFileSync('git', ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'], {
      cwd: apiPath,
      stdio: 'ignore'
    })

    const materialized = await materializePlainFolderTaskFolder({
      plan: {
        projectId: 'proj-acme',
        anchor: {
          memberId: 'member-anchor',
          displayName: 'acme-platform',
          kind: 'folder',
          sourcePath: parentRoot,
          segment: 'acme-platform'
        },
        companions: [
          {
            memberId: 'member-api',
            displayName: 'api',
            kind: 'git',
            sourcePath: apiPath,
            segment: 'api'
          }
        ]
      },
      taskRootPath: taskRoot,
      branchName: 'feat/unmerged-companion'
    })

    const apiCheckout = path.join(taskRoot, 'api')
    await fs.writeFile(path.join(apiCheckout, 'work.txt'), 'unmerged\n', 'utf8')
    execFileSync('git', ['add', 'work.txt'], { cwd: apiCheckout, stdio: 'ignore' })
    execFileSync('git', ['commit', '-qm', 'unmerged work'], { cwd: apiCheckout, stdio: 'ignore' })
    execFileSync('git', ['push', '-q', '-u', 'origin', 'feat/unmerged-companion'], {
      cwd: apiCheckout,
      stdio: 'ignore'
    })
    const expectedHead = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: apiCheckout,
      encoding: 'utf8'
    }).trim()

    await cleanupCompanionMembersForWorktree({
      taskFolderRoot: taskRoot,
      members: materialized.members,
      anchorCheckoutPath: '',
      deleteBranch: true
    })

    const remainingHead = execFileSync('git', ['rev-parse', 'refs/heads/feat/unmerged-companion'], {
      cwd: apiPath,
      encoding: 'utf8'
    }).trim()
    expect(remainingHead).toBe(expectedHead)
  })
})
