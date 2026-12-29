import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import { GIT_TASK_FOLDER_METHODS } from './git-task-folder-methods'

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
      getFolderWorkspaces: () => [],
      getSettings: () => ({ workspaceDir: '' }),
      getAllWorktreeMeta: () => ({ 'folder::task': meta }),
      getWorktreeMetaForHost: (id: string, host: string) =>
        id === 'folder::task' && host === 'local' ? meta : undefined
    }
    const runtime = {
      parts: {
        host: {
          requireStore: () => store
        },
        catalog: { showManagedWorktree: vi.fn(async () => ({ id: 'folder::task', hostId })) }
      }
    }
    return { runtime, memberPath, meta }
  }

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

  it('reports a member as deleted only when no work of it can be left anywhere', async () => {
    const { runtime, memberPath, meta } = await setup('local')
    const root = meta.taskFolderRoot
    const sources = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tf-sources-'))
    tempDirs.push(sources)
    await fs.mkdir(path.join(sources, 'kept'))
    await fs.mkdir(path.join(root, 'checkout-kept'))
    const member = (memberId: string, sourcePath: string, checkoutPath?: string) => ({
      memberId,
      repoId: memberId,
      displayName: memberId,
      kind: 'git' as const,
      sourcePath,
      checkoutPath: checkoutPath ?? path.join(root, memberId),
      relativePath: memberId
    })
    meta.taskFolderMembers.push(
      member('gone', path.join(sources, 'gone')),
      member('source-kept', path.join(sources, 'kept')),
      member('source-unmounted', path.join(sources, 'drive', 'repo')),
      member('checkout-kept', path.join(sources, 'gone')),
      member('checkout-elsewhere', path.join(sources, 'gone'), path.join(sources, 'elsewhere')),
      // The workspace's own repository, whose id prefixes `folder::task`.
      member('folder', path.join(sources, 'gone'))
    )

    await expect(
      callMethod('git.taskFolderStatus', { worktree: 'id:folder::task' }, runtime)
    ).resolves.toMatchObject({
      deletedMemberIds: ['gone'],
      repositories: [
        { memberId: 'api', rootPath: memberPath, changes: [{ path: 'new.txt' }] },
        { memberId: 'checkout-kept', error: expect.any(String) }
      ]
    })
  })
})
