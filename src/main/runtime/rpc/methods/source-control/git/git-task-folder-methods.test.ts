import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectMultiRepoWorkspaceStatus } from '../../../../workspaces/source-control/multi-repo-status-aggregator'
import type { RpcContext } from '../../../core'
import { GIT_TASK_FOLDER_METHODS } from './git-task-folder-methods'
import { OrcaRuntimeService } from '../../../../orca-runtime'
import { partialRuntimeStore } from '../../../../construction/test-context/runtime-store-partial-fixture'
import type { WorktreeMeta } from '../../../../../../shared/worktree/meta-types'

const execFileAsync = promisify(execFile)

async function initGitRepo(dir: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true })
  await execFileAsync('git', ['init', '-b', 'task'], { cwd: dir })
  await execFileAsync('git', ['config', 'user.email', 'test@orca.local'], {
    cwd: dir
  })
  await execFileAsync('git', ['config', 'user.name', 'Orca Test'], {
    cwd: dir
  })
  await fs.writeFile(path.join(dir, 'a.txt'), 'initial\n', 'utf8')
  await execFileAsync('git', ['add', '.'], { cwd: dir })
  await execFileAsync('git', ['commit', '-m', 'init'], { cwd: dir })
}

function callMethod(name: string, params: unknown, runtime: unknown): Promise<unknown> {
  const method = GIT_TASK_FOLDER_METHODS.find((entry) => entry.name === name)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only `runtime`.
  const context = { runtime } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: params match the method's schema.
  const handler = method.handler as (input: unknown, ctx: RpcContext) => Promise<unknown>
  return handler(method.params ? method.params.parse(params) : params, context)
}

describe('Task Folder Source Control RPCs', () => {
  const tempDirs: string[] = []
  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  async function setup(hostId: string) {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tf-rpc-')))
    tempDirs.push(root)
    const memberPath = path.join(root, 'api')
    await initGitRepo(memberPath)
    await fs.writeFile(path.join(memberPath, 'new.txt'), 'hello\n', 'utf8')
    const meta = {
      taskFolderRoot: root,
      taskFolderMembers: [
        {
          memberId: 'api',
          displayName: 'api',
          kind: 'git' as const,
          sourcePath: memberPath,
          checkoutPath: memberPath,
          relativePath: 'api'
        }
      ]
    }
    const store = {
      getRepos: () => [],
      getProjects: () => [],
      getProjectGroups: () => [],
      getSettings: () => ({ workspaceDir: '' }),
      getAllWorktreeMeta: () => ({ 'folder::task': meta }),
      getWorktreeMetaForHost: (id: string, host: string) =>
        id === 'folder::task' && host === 'local' ? meta : undefined
    }
    const runtime = {
      showManagedWorktree: vi.fn(async () => ({ id: 'folder::task', hostId })),
      requireStore: () => store
    }
    return { runtime, memberPath, meta }
  }

  async function readStatusToken(memberPath: string) {
    const { repositories } = await collectMultiRepoWorkspaceStatus({ workspaceRoot: memberPath })
    return repositories[0]?.statusToken
  }

  it('limits a member review to the selected host checkout without narrowing whole-task reads', async () => {
    const { runtime, memberPath, meta } = await setup('local')
    const sibling = path.join(meta.taskFolderRoot, 'web')
    await initGitRepo(sibling)
    meta.taskFolderMembers.push({
      memberId: 'web',
      displayName: 'web',
      kind: 'git',
      sourcePath: sibling,
      checkoutPath: sibling,
      relativePath: 'web'
    })
    const status = (memberRootPath?: string) =>
      callMethod('git.taskFolderStatus', { worktree: 'id:folder::task', memberRootPath }, runtime)

    await expect(status(memberPath)).resolves.toMatchObject({
      repositories: [{ rootPath: memberPath, changes: [{ path: 'new.txt' }] }]
    })
    await expect(status(meta.taskFolderRoot)).rejects.toThrow(/not found/)
    await expect(status()).resolves.toMatchObject({
      repositories: [{ rootPath: memberPath }, { rootPath: sibling }]
    })
  })

  it('commits a member checkout of the Task Folder on this host', async () => {
    const { runtime, memberPath } = await setup('local')

    const result = await callMethod(
      'git.taskFolderCommitMember',
      {
        worktree: 'id:folder::task',
        memberRootPath: memberPath,
        message: 'add new',
        expectedStatus: await readStatusToken(memberPath)
      },
      runtime
    )

    expect(result).toMatchObject({ committedStagedOnly: false })
    const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%s'], { cwd: memberPath })
    expect(stdout.trim()).toBe('add new')
  })

  it('pushes a member checkout to its remote', async () => {
    const { runtime, memberPath } = await setup('local')
    const origin = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tf-origin-'))
    tempDirs.push(origin)
    await execFileAsync('git', ['init', '--bare'], { cwd: origin })
    await execFileAsync('git', ['remote', 'add', 'origin', origin], { cwd: memberPath })

    const result = await callMethod(
      'git.taskFolderPushMember',
      {
        worktree: 'id:folder::task',
        memberRootPath: memberPath,
        expectedStatus: await readStatusToken(memberPath)
      },
      runtime
    )

    expect(result).toMatchObject({ branch: 'task', remote: 'origin' })
    const { stdout } = await execFileAsync('git', ['rev-parse', 'refs/heads/task'], { cwd: origin })
    expect(stdout.trim()).toMatch(/^[0-9a-f]{40}$/)
  })

  it("diffs a member's tracked file", async () => {
    const { runtime, memberPath } = await setup('local')
    await fs.writeFile(path.join(memberPath, 'a.txt'), 'changed\n', 'utf8')

    const result = await callMethod(
      'git.taskFolderMemberDiff',
      { worktree: 'id:folder::task', memberRootPath: memberPath, filePath: 'a.txt' },
      runtime
    )

    expect(result).toMatchObject({ diff: expect.stringContaining('+changed') })
  })

  it("shows a member's untracked text file as added lines", async () => {
    const { runtime, memberPath } = await setup('local')

    const result = await callMethod(
      'git.taskFolderMemberDiff',
      {
        worktree: 'id:folder::task',
        memberRootPath: memberPath,
        filePath: 'new.txt',
        untracked: true
      },
      runtime
    )

    expect(result).toMatchObject({ diff: expect.stringContaining('+hello') })
  })

  it("returns an empty diff for a member's untracked binary file", async () => {
    const { runtime, memberPath } = await setup('local')
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d])
    await fs.writeFile(path.join(memberPath, 'favicon.png'), pngHeader)

    const result = await callMethod(
      'git.taskFolderMemberDiff',
      {
        worktree: 'id:folder::task',
        memberRootPath: memberPath,
        filePath: 'favicon.png',
        untracked: true
      },
      runtime
    )

    expect(result).toEqual({ diff: '' })
  })

  it("refuses to commit or push a path that is not one of the Task Folder's members", async () => {
    const { runtime } = await setup('local')
    const outsider = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tf-outsider-'))
    tempDirs.push(outsider)
    await initGitRepo(outsider)
    const target = { worktree: 'id:folder::task', memberRootPath: outsider }

    await expect(
      callMethod('git.taskFolderCommitMember', { ...target, message: 'x' }, runtime)
    ).rejects.toThrow('not found in this workspace')
    await expect(callMethod('git.taskFolderPushMember', target, runtime)).rejects.toThrow(
      'not found in this workspace'
    )
  })

  it('refuses a workspace this host only relays over SSH', async () => {
    const { runtime } = await setup('ssh:box')

    await expect(
      callMethod('git.taskFolderStatus', { worktree: 'id:folder::task' }, runtime)
    ).rejects.toThrow('not available for this workspace host')
  })

  it("resolves a folder project's Task Folder through the host's own workspace lookup", async () => {
    const anchor = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tf-anchor-')))
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tf-task-')))
    tempDirs.push(anchor, root)
    const memberPath = path.join(root, 'api')
    await initGitRepo(memberPath)
    await fs.writeFile(path.join(memberPath, 'new.txt'), 'hello\n', 'utf8')
    const repo = {
      id: 'anchor',
      path: anchor,
      displayName: 'anchor',
      badgeColor: 'blue',
      addedAt: 1,
      kind: 'folder' as const
    }
    // A folder project's Task Folder is an instance row of the anchor folder, rooted elsewhere.
    const worktreeId = `anchor::${anchor}::workspace:task-1`
    const rows: Record<string, WorktreeMeta> = {
      [worktreeId]: {
        instanceId: 'task-1',
        hostId: 'local',
        displayName: 'test-work',
        comment: '',
        linkedIssue: null,
        linkedPR: null,
        linkedLinearIssue: null,
        isArchived: false,
        isUnread: false,
        isPinned: false,
        sortOrder: 0,
        lastActivityAt: 0,
        taskFolderRoot: root,
        taskFolderMembers: [
          {
            memberId: 'api',
            displayName: 'api',
            kind: 'git',
            sourcePath: memberPath,
            checkoutPath: memberPath,
            relativePath: 'api'
          }
        ]
      }
    }
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getProjectGroups: () => [],
        getProjects: () => [],
        getRepos: () => [repo],
        getRepo: (id) => (id === repo.id ? repo : undefined),
        getAllWorktreeMeta: () => rows,
        getWorktreeMeta: (id) => rows[id],
        getWorktreeMetaForHost: (id, host) => (host === 'local' ? rows[id] : undefined),
        setWorktreeMeta: (target, updates) => (rows[target.id] = { ...rows[target.id], ...updates })
      })
    )

    const snapshot = await callMethod(
      'git.taskFolderStatus',
      { worktree: `id:${worktreeId}` },
      runtime
    )

    expect(snapshot).toMatchObject({
      repositories: [{ rootPath: memberPath, changes: [{ path: 'new.txt' }] }]
    })
  })
})
