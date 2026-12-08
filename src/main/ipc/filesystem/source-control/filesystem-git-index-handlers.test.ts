import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { IpcMainInvokeEvent } from 'electron'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { getConflictResolutions } from '../../../../shared/source-control/listing/source-control-entry-actions'
import type { GitConflictKind } from '../../../../shared/git/status/git-status-types'
import { getStatus } from '../../../git/source-control/status/status-read'
import type { IpcHandleListener, IpcHandleRegistrar } from '../../lazy-ipc-handle-group'
import type { FilesystemHandlerContext } from '../filesystem-handler-context'
import { registerFilesystemGitIndexHandlers } from './filesystem-git-index-handlers'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() } }))
vi.mock('../../worktrees/removal/registered-worktree-roots-cache', () => ({
  resolveRegisteredWorktreePath: async (worktreePath: string) => worktreePath
}))
vi.mock('../../../providers/execution-host-provider-dispatch', () => ({
  requireReachableGitRoute: () => undefined
}))

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Orca Test',
  GIT_AUTHOR_EMAIL: 'orca@example.test',
  GIT_COMMITTER_NAME: 'Orca Test',
  GIT_COMMITTER_EMAIL: 'orca@example.test',
  GIT_EDITOR: 'true'
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers never read their event.
const event = {} as IpcMainInvokeEvent

describe('git:resolveConflict on a real merge conflict', () => {
  const handlers = new Map<string, IpcHandleListener>()
  const tempPaths: string[] = []

  beforeAll(() => {
    for (const [name, value] of Object.entries(GIT_ENV)) {
      vi.stubEnv(name, value)
    }
    const ipc: IpcHandleRegistrar = {
      handle: (channel, listener) => handlers.set(channel, listener)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the git index handlers read the store only through the mocked worktree registry.
    registerFilesystemGitIndexHandlers({ store: {} } as FilesystemHandlerContext, ipc)
  })

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  afterEach(() => {
    for (const path of tempPaths.splice(0)) {
      rmSync(path, { recursive: true, force: true })
    }
  })

  function createMergeConflict(kind: GitConflictKind): string {
    const repoPath = mkdtempSync(join(tmpdir(), 'orca-resolve-conflict-'))
    tempPaths.push(repoPath)
    const git = (...args: string[]) =>
      execFileSync('git', args, {
        cwd: repoPath,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    const write = (text: string) => writeFileSync(join(repoPath, 'a.txt'), text)
    git('init', '--quiet', '-b', 'main')
    git('config', 'merge.conflictStyle', 'merge')
    git('config', 'core.hooksPath', '.git/no-hooks')
    const addedOnBothSides = kind === 'both_added'
    if (addedOnBothSides) {
      writeFileSync(join(repoPath, 'other.txt'), 'base\n')
    } else {
      write('base\n')
    }
    git('add', '.')
    git('commit', '--quiet', '-m', 'base')
    const change = (side: 'edit' | 'delete', text: string) => {
      if (side === 'delete') {
        git('rm', '--quiet', 'a.txt')
      } else {
        write(text)
        git('add', 'a.txt')
      }
      git('commit', '--quiet', '-m', text)
    }
    git('checkout', '--quiet', '-b', 'feature')
    change(kind === 'deleted_by_them' ? 'delete' : 'edit', 'feature\n')
    git('checkout', '--quiet', 'main')
    change(kind === 'deleted_by_us' ? 'delete' : 'edit', 'main\n')
    expect(() => git('merge', 'feature')).toThrow()
    return repoPath
  }

  const cases: {
    kind: GitConflictKind
    file: 'present' | 'missing'
    offered: string[]
    run: string
    outcome: 'kept' | 'removed'
  }[] = [
    {
      kind: 'both_modified',
      file: 'missing',
      offered: ['keep_deletion'],
      run: 'keep_deletion',
      outcome: 'removed'
    },
    {
      kind: 'both_added',
      file: 'missing',
      offered: ['keep_deletion'],
      run: 'keep_deletion',
      outcome: 'removed'
    },
    {
      kind: 'both_modified',
      file: 'present',
      offered: ['mark_resolved'],
      run: 'mark_resolved',
      outcome: 'kept'
    },
    {
      kind: 'both_added',
      file: 'present',
      offered: ['mark_resolved'],
      run: 'mark_resolved',
      outcome: 'kept'
    },
    {
      kind: 'deleted_by_us',
      file: 'present',
      offered: ['keep_file', 'keep_deletion'],
      run: 'keep_file',
      outcome: 'kept'
    },
    {
      kind: 'deleted_by_them',
      file: 'present',
      offered: ['keep_file', 'keep_deletion'],
      run: 'keep_deletion',
      outcome: 'removed'
    },
    {
      kind: 'deleted_by_us',
      file: 'missing',
      offered: ['keep_deletion'],
      run: 'keep_deletion',
      outcome: 'removed'
    },
    {
      kind: 'deleted_by_them',
      file: 'missing',
      offered: ['keep_deletion'],
      run: 'keep_deletion',
      outcome: 'removed'
    }
  ]

  it.each(cases)(
    '$kind with the file $file offers $offered and $run resolves it',
    async ({ kind, file, offered, run, outcome }) => {
      const repoPath = createMergeConflict(kind)
      if (file === 'missing') {
        unlinkSync(join(repoPath, 'a.txt'))
      }

      const before = (await getStatus(repoPath)).entries.find((e) => e.path === 'a.txt')
      expect(before).toMatchObject({
        conflictKind: kind,
        conflictStatus: 'unresolved'
      })
      expect(getConflictResolutions(before!)).toEqual(offered)

      await handlers.get('git:resolveConflict')!(event, {
        worktreePath: repoPath,
        filePath: 'a.txt',
        resolution: run
      })

      const after = (await getStatus(repoPath)).entries.filter((e) => e.path === 'a.txt')
      expect(after.some((e) => e.conflictStatus === 'unresolved')).toBe(false)
      const indexed = execFileSync('git', ['ls-files', '--stage', '--', 'a.txt'], {
        cwd: repoPath,
        encoding: 'utf8'
      })
      expect(indexed.length > 0).toBe(outcome === 'kept')
      expect(existsSync(join(repoPath, 'a.txt'))).toBe(outcome === 'kept')
    }
  )
})
