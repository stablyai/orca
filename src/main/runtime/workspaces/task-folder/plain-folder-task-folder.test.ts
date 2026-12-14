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
    const apiPath = path.join(parentRoot, 'services', 'api')
    const skippedPath = path.join(parentRoot, 'skip')
    const hiddenPath = path.join(parentRoot, 'tools', 'hidden')
    await fs.mkdir(skippedPath)
    await fs.mkdir(hiddenPath, { recursive: true })
    initGitRepo(skippedPath)
    initGitRepo(hiddenPath)
    const webPath = path.join(parentRoot, 'web')
    await fs.mkdir(apiPath, { recursive: true })
    await fs.mkdir(webPath, { recursive: true })
    initGitRepo(apiPath)
    initGitRepo(webPath)
    const docs = path.join(parentRoot, 'docs')
    await fs.mkdir(docs)
    await fs.writeFile(path.join(docs, 'schema.json'), 'schema')
    const configPath = path.join(parentRoot, 'services', 'config.json')
    await fs.writeFile(configPath, '{}')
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
    expect(materialized.linkedRootEntries.sort()).toEqual([
      'docker-compose.yml',
      'docs/schema.json',
      'services/config.json'
    ])
    await expect(fs.lstat(path.join(taskRoot, 'skip'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(fs.lstat(path.join(taskRoot, 'tools', 'hidden'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
    expect(await fs.readFile(path.join(taskRoot, 'services', 'config.json'), 'utf8')).toBe('{}')

    expect(await fs.readFile(path.join(taskRoot, 'docs', 'schema.json'), 'utf8')).toBe('schema')
    await fs.unlink(path.join(taskRoot, 'docs', 'schema.json'))
    expect(await fs.readFile(path.join(docs, 'schema.json'), 'utf8')).toBe('schema')
    const apiCheckout = path.join(taskRoot, 'services', 'api')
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

    // A moved checkout may still depend on its registered index.
    const movedCheckout = path.join(taskRoot, 'moved-web')
    await fs.rename(webCheckout, movedCheckout)
    await expect(
      assertCompanionMembersCleanForRemoval({
        members: materialized.members,
        anchorCheckoutPath: ''
      })
    ).rejects.toThrow(/web/)
    await fs.rename(movedCheckout, webCheckout)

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
    expect(await fs.readFile(path.join(docs, 'schema.json'), 'utf8')).toBe('schema')
    expect(await fs.readFile(configPath, 'utf8')).toBe('{}')
    const parentCompose = await fs.readFile(composePath, 'utf8')
    expect(parentCompose).toBe('version: "3.9"\n')
  })

  it('preserves user files in .orca after the last checkout is removed', async () => {
    const taskFolderRoot = await createTempDir('orca-plain-notes-')
    const notes = path.join(taskFolderRoot, '.orca', 'notes.md')
    await fs.mkdir(path.dirname(notes))
    await fs.writeFile(notes, 'draft')
    await cleanupCompanionMembersForWorktree({
      taskFolderRoot,
      members: [],
      anchorCheckoutPath: ''
    })
    expect(await fs.readFile(notes, 'utf8')).toBe('draft')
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

  describe('with a checked-out submodule in a companion', () => {
    const git = (cwd: string, ...args: string[]): string =>
      execFileSync('git', ['-c', 'protocol.file.allow=always', ...args], {
        cwd,
        stdio: 'pipe',
        encoding: 'utf8'
      })

    async function createWorkspaceWithSubmodule() {
      const parentRoot = await createTempDir('orca-plain-submodule-')
      const taskRoot = path.join(await createTempDir('orca-plain-task-submodule-'), 'feat')
      const member = async (name: string) => {
        const sourcePath = path.join(parentRoot, name)
        await fs.mkdir(sourcePath)
        initGitRepo(sourcePath)
        return {
          memberId: `member-${name}`,
          displayName: name,
          kind: 'git' as const,
          sourcePath,
          segment: name
        }
      }
      const lib = await member('lib')
      const api = await member('api')
      git(api.sourcePath, 'submodule', 'add', '-q', lib.sourcePath, 'lib')
      git(api.sourcePath, 'commit', '-qm', 'add lib')
      const { members } = await materializePlainFolderTaskFolder({
        plan: {
          projectId: 'proj-acme',
          anchor: {
            memberId: 'member-anchor',
            displayName: 'acme-platform',
            kind: 'folder',
            sourcePath: parentRoot,
            segment: 'acme-platform'
          },
          companions: [api]
        },
        taskRootPath: taskRoot,
        branchName: 'feat/submodule'
      })
      const apiCheckout = path.join(taskRoot, 'api')
      git(apiCheckout, 'submodule', 'update', '-q', '--init')
      const submodule = path.join(apiCheckout, 'lib')
      git(submodule, 'config', 'user.email', 'test@orca.local')
      git(submodule, 'config', 'user.name', 'Orca Test')
      return { taskRoot, members, apiCheckout, submodule }
    }

    it('removes it when the submodule has nothing to lose', async () => {
      const { taskRoot, members } = await createWorkspaceWithSubmodule()
      await assertCompanionMembersCleanForRemoval({ members, anchorCheckoutPath: '' })
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: taskRoot,
        members,
        anchorCheckoutPath: ''
      })
      await expect(fs.lstat(taskRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it.each([
      {
        name: 'an edit its own config hides',
        refusal: /uncommitted changes: api\./,
        arrange: async ({ apiCheckout, submodule }: { apiCheckout: string; submodule: string }) => {
          git(apiCheckout, 'config', 'submodule.lib.ignore', 'all')
          await fs.writeFile(path.join(submodule, 'work.txt'), 'draft')
        }
      },
      {
        name: 'an unpushed commit',
        refusal: /only copy of commits[^:]*: api\./,
        arrange: async ({ apiCheckout, submodule }: { apiCheckout: string; submodule: string }) => {
          await fs.writeFile(path.join(submodule, 'work.txt'), 'draft')
          git(submodule, 'add', 'work.txt')
          git(submodule, 'commit', '-qm', 'local only')
          git(apiCheckout, 'commit', '-qam', 'bump lib')
        }
      }
    ])('keeps a submodule holding $name', async ({ arrange, refusal }) => {
      const workspace = await createWorkspaceWithSubmodule()
      const { taskRoot, members, submodule } = workspace
      await arrange(workspace)
      await expect(
        assertCompanionMembersCleanForRemoval({ members, anchorCheckoutPath: '' })
      ).rejects.toThrow(refusal)

      // The work can also appear after that check, so the removal itself must keep it.
      await expect(
        cleanupCompanionMembersForWorktree({
          taskFolderRoot: taskRoot,
          members,
          anchorCheckoutPath: ''
        })
      ).rejects.toThrow('Failed to remove companion checkouts: api.')
      expect(await fs.readFile(path.join(submodule, 'work.txt'), 'utf8')).toBe('draft')
    })
  })
})
