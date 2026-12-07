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
    expect(linkedComposeStat.isSymbolicLink()).toBe(true)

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
})
