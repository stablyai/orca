import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./filesystem-git-history-handlers', () => ({
  registerFilesystemGitHistoryHandlers: vi.fn()
}))

const { registerFilesystemGitStatusHandlers } = await import('./filesystem-git-status-handlers')
const { registerFilesystemGitDiffHandlers } = await import('./filesystem-git-diff-handlers')

let base: string | null = null
afterEach(() => {
  if (base) {
    rmSync(base, { recursive: true, force: true })
  }
  base = null
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd })
}

it('diffs a Task Folder member checkout only for the workspace that records it', async () => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'orca-task-folder-diff-')))
  const source = join(base, 'parent', 'api')
  mkdirSync(source, { recursive: true })
  git(source, 'init', '-q', '-b', 'main')
  writeFileSync(join(source, 'x.ts'), 'a\nb\nc\n')
  git(source, 'add', '.')
  git(source, 'commit', '-qm', 'init')
  const baseOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source }).toString().trim()
  const checkout = join(base, 'task', 'api')
  git(source, 'worktree', 'add', '-q', '-b', 'task', checkout)
  writeFileSync(join(checkout, 'x.ts'), 'a\nB\nc\n')
  const meta: Partial<WorktreeMeta> = {
    taskFolderRoot: join(base, 'task'),
    taskFolderMembers: [
      {
        memberId: 'api',
        displayName: 'api',
        kind: 'git',
        sourcePath: source,
        checkoutPath: checkout,
        relativePath: 'api'
      }
    ]
  }
  const store = {
    getRepos: () => [],
    getWorktreeMetaForHost: (worktreeId: string) => (worktreeId === 'task-ws' ? meta : undefined)
  }
  const handlers = new Map<string, IpcHandleListener>()
  const ipc: IpcHandleRegistrar = { handle: (channel, listener) => handlers.set(channel, listener) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git:diff reads only these store fields.
  const context = { store, gitStatusCancellations: {} } as unknown as FilesystemHandlerContext
  await registerFilesystemGitStatusHandlers(context, ipc)
  registerFilesystemGitDiffHandlers(context, ipc)
  const diff = (taskFolderWorktreeId: string): unknown =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git:diff ignores its event.
    handlers.get('git:diff')?.({} as IpcMainInvokeEvent, {
      worktreePath: checkout,
      filePath: 'x.ts',
      staged: false,
      compareAgainstHead: true,
      taskFolderWorktreeId
    })

  await expect(diff('task-ws')).resolves.toMatchObject({
    originalContent: 'a\nb\nc\n',
    modifiedContent: 'a\nB\nc\n'
  })
  await expect(diff('other-ws')).rejects.toThrow('Access denied')

  const commitDiff = (taskFolderWorktreeId: string): unknown =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: git:commitDiff ignores its event.
    handlers.get('git:commitDiff')?.({} as IpcMainInvokeEvent, {
      worktreePath: checkout,
      commitOid: null,
      parentOid: baseOid,
      filePath: 'x.ts',
      taskFolderWorktreeId
    })

  await expect(commitDiff('task-ws')).resolves.toMatchObject({
    originalContent: 'a\nb\nc\n',
    modifiedContent: 'a\nB\nc\n'
  })
  await expect(commitDiff('other-ws')).rejects.toThrow('Access denied')
})
