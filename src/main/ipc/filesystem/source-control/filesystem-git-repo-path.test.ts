import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerFilesystemGitStatusHandlers } from './filesystem-git-status-handlers'
import { registerFilesystemGitDiffHandlers } from './filesystem-git-diff-handlers'
import { getDiff } from '../../../git/source-control/diffs/file-diff'
import { getCommitDiff } from '../../../git/source-control/comparisons/commit-diff'

// A workspace may hold independent repositories. A diff of one of them runs Git in that repository
// and validates the file path against it, while a call without `repoPath` stays byte-identical to
// the pre-repoPath behavior.

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('./wsl-gated-worktree-git-read', () => ({
  readWorktreeGitUnlessWslStopped: async (
    _store: unknown,
    requestedPath: string,
    _wake: unknown,
    read: (path: string, options: unknown) => unknown
  ) => read(requestedPath, {})
}))
vi.mock('./filesystem-git-history-handlers', () => ({
  registerFilesystemGitHistoryHandlers: vi.fn()
}))
vi.mock('../../../git/source-control/diffs/file-diff', () => ({ getDiff: vi.fn() }))
vi.mock('../../../git/source-control/comparisons/commit-diff', () => ({ getCommitDiff: vi.fn() }))
vi.mock('../../../git/source-control/comparisons/branch-diff', () => ({ getBranchDiff: vi.fn() }))
vi.mock('../../../providers/execution-host-provider-dispatch', () => ({
  requireReachableGitRoute: vi.fn()
}))

// Containment runs on real paths, so the workspace is a real directory rather than a fixed string.
let worktreePath = ''
let nestedRepoPath = ''
const commitOid = 'a'.repeat(40)
const diff = {
  kind: 'text' as const,
  originalContent: 'old',
  modifiedContent: 'new',
  originalIsBinary: false as const,
  modifiedIsBinary: false as const
}

/** Options every handler adds: the interactive tier plus the default encoding guess. */
const readOptions = { admissionTier: 'interactive' as const, guessFileEncoding: true }

beforeAll(async () => {
  worktreePath = await mkdtemp(join(tmpdir(), 'orca-fs-repo-path-'))
  // The named directory must be a repository root, not a plain subdirectory of the worktree.
  await mkdir(join(worktreePath, 'pkg', 'sub', '.git', 'objects'), { recursive: true })
  await mkdir(join(worktreePath, 'pkg', 'sub', '.git', 'refs'), { recursive: true })
  await writeFile(join(worktreePath, 'pkg', 'sub', '.git', 'HEAD'), 'ref: refs/heads/main\n')
  // The helper answers the resolved location, which differs from the temp root on macOS.
  nestedRepoPath = await realpath(join(worktreePath, 'pkg', 'sub'))
})

afterAll(async () => {
  await rm(worktreePath, { recursive: true, force: true })
})

type Listener = IpcHandleListener

async function invoke(channel: string, args: Record<string, unknown>): Promise<unknown> {
  const listeners = new Map<string, Listener>()
  const ipc: IpcHandleRegistrar = {
    handle: (registered, listener) => listeners.set(registered, listener)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers under test read only these two context fields.
  const context = {
    store: {},
    gitStatusCancellations: {}
  } as unknown as FilesystemHandlerContext
  await registerFilesystemGitStatusHandlers(context, ipc)
  registerFilesystemGitDiffHandlers(context, ipc)
  const listener = listeners.get(channel)
  if (!listener) {
    throw new Error(`no ${channel} handler`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no handler read here reads the Electron event.
  return listener({} as IpcMainInvokeEvent, args)
}

beforeEach(() => {
  vi.mocked(getDiff).mockReset().mockResolvedValue(diff)
  vi.mocked(getCommitDiff).mockReset().mockResolvedValue(diff)
})

describe('git:diff repository scope', () => {
  it('TC-009-1 runs in the repository directory and validates the file path against it', async () => {
    await invoke('git:diff', {
      worktreePath,
      repoPath: 'pkg/sub',
      filePath: 'src/a.ts',
      staged: false
    })

    expect(getDiff).toHaveBeenCalledWith(
      nestedRepoPath,
      join('src', 'a.ts'),
      false,
      undefined,
      readOptions
    )
  })

  it('TC-009-2 keeps a call without repoPath identical to the previous arguments', async () => {
    await invoke('git:diff', { worktreePath, filePath: 'src/a.ts', staged: true })

    expect(getDiff).toHaveBeenCalledWith(
      worktreePath,
      join('src', 'a.ts'),
      true,
      undefined,
      readOptions
    )
  })

  it('TC-009-3 refuses a file that only stays inside the workspace, not inside the repository', async () => {
    await expect(
      invoke('git:diff', {
        worktreePath,
        repoPath: 'pkg/sub',
        filePath: '../root.ts',
        staged: false
      })
    ).rejects.toThrow('Access denied')
    expect(getDiff).not.toHaveBeenCalled()
  })

  it.each(['/etc', '../other', 'a/../../b', 'a\\b'])(
    'TC-009-3 refuses repository path %s without reading Git',
    async (repoPath) => {
      await expect(
        invoke('git:diff', { worktreePath, repoPath, filePath: 'src/a.ts', staged: false })
      ).rejects.toThrow('invalid_repo_path')
      expect(getDiff).not.toHaveBeenCalled()
    }
  )
})

describe('git:commitDiff repository scope', () => {
  it('TC-009-1 runs in the repository directory and validates both paths against it', async () => {
    await invoke('git:commitDiff', {
      worktreePath,
      repoPath: 'pkg/sub',
      commitOid,
      filePath: 'src/a.ts',
      oldPath: 'src/old.ts'
    })

    expect(getCommitDiff).toHaveBeenCalledWith(
      nestedRepoPath,
      {
        commitOid,
        parentOid: null,
        filePath: join('src', 'a.ts'),
        oldPath: join('src', 'old.ts')
      },
      readOptions
    )
  })

  it('TC-009-2 keeps a call without repoPath identical to the previous arguments', async () => {
    await invoke('git:commitDiff', { worktreePath, commitOid, filePath: 'src/a.ts' })

    expect(getCommitDiff).toHaveBeenCalledWith(
      worktreePath,
      { commitOid, parentOid: null, filePath: join('src', 'a.ts'), oldPath: undefined },
      readOptions
    )
  })

  it('TC-009-3 refuses an old path outside the repository', async () => {
    await expect(
      invoke('git:commitDiff', {
        worktreePath,
        repoPath: 'pkg/sub',
        commitOid,
        filePath: 'src/a.ts',
        oldPath: '../old.ts'
      })
    ).rejects.toThrow('Access denied')
    expect(getCommitDiff).not.toHaveBeenCalled()
  })
})
