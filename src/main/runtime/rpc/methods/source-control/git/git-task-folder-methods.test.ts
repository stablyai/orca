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
      getSettings: () => ({ workspaceDir: '' }),
      getAllWorktreeMeta: () => ({ 'folder::task': meta }),
      getWorktreeMetaForHost: (id: string, host: string) =>
        id === 'folder::task' && host === 'local' ? meta : undefined
    }
    const runtime = {
      showManagedWorktree: vi.fn(async () => ({ id: 'folder::task', hostId })),
      requireStore: () => store
    }
    return { runtime, memberPath }
  }

  it("reads the Task Folder's member repositories from this host's own metadata", async () => {
    const { runtime, memberPath } = await setup('local')

    const snapshot = await callMethod(
      'git.taskFolderStatus',
      { worktree: 'id:folder::task' },
      runtime
    )

    expect(runtime.showManagedWorktree).toHaveBeenCalledWith('id:folder::task')
    expect(snapshot).toMatchObject({
      repositories: [{ rootPath: memberPath, changes: [{ path: 'new.txt' }] }]
    })
  })

  it('commits a member checkout of the Task Folder on this host', async () => {
    const { runtime, memberPath } = await setup('local')

    const result = await callMethod(
      'git.taskFolderCommitMember',
      {
        worktree: 'id:folder::task',
        memberRootPath: memberPath,
        message: 'add new'
      },
      runtime
    )

    expect(result).toMatchObject({ committedStagedOnly: false })
    const { stdout } = await execFileAsync('git', ['log', '-1', '--format=%s'], { cwd: memberPath })
    expect(stdout.trim()).toBe('add new')
  })

  it('refuses a workspace this host only relays over SSH', async () => {
    const { runtime } = await setup('ssh:box')

    await expect(
      callMethod('git.taskFolderStatus', { worktree: 'id:folder::task' }, runtime)
    ).rejects.toThrow('not available for this workspace host')
  })
})
