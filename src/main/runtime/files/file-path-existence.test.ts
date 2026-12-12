import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as fsPromises from 'node:fs/promises'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import { RuntimeFileAccess } from './file-access'
import type { ResolvedRuntimeFileTarget } from './file-target'
import { SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE } from '../../../shared/terminal/runtime-terminal-file-path'

describe('RuntimeFileAccess.hostPathsExistRuntimeFiles', () => {
  let rootDir: string
  let workspaceDir: string
  let outsideDir: string
  let outsideFile: string
  let outsideSubdir: string
  let missingFile: string

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-host-paths-exist-')))
    workspaceDir = join(rootDir, 'workspace')
    outsideDir = join(rootDir, 'outside')
    outsideFile = join(outsideDir, 'report.html')
    outsideSubdir = join(outsideDir, 'nested')
    missingFile = join(outsideDir, 'missing.html')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(outsideSubdir, { recursive: true })
    await writeFile(outsideFile, 'hello world')
  })

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true })
  })

  function createAccess(overrides?: { executionHostId?: string }) {
    const resolveRuntimeFileTarget = vi.fn(
      async (): Promise<ResolvedRuntimeFileTarget> =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostPathsExistRuntimeFiles reads only worktree and executionHostId.
        ({
          worktree: {
            id: 'wt-1',
            path: workspaceDir
          },
          executionHostId: overrides?.executionHostId ?? 'local'
        }) as ResolvedRuntimeFileTarget
    )
    const getRepos = vi.fn(() => [])
    const getAllWorktreeMeta = vi.fn(() => ({}))
    const store = partialRuntimeStore({ getRepos, getAllWorktreeMeta })
    const access = new RuntimeFileAccess({
      requireStore: () => store,
      resolveRuntimeFileTarget,
      openFile: vi.fn(),
      openDiff: vi.fn()
    })
    return { access, resolveRuntimeFileTarget, getRepos, getAllWorktreeMeta }
  }

  it('stats 100 out-of-workspace paths in one batch with 1 target lookup and 0 worktree walks', async () => {
    const { access, resolveRuntimeFileTarget, getRepos, getAllWorktreeMeta } = createAccess()
    const paths = Array.from({ length: 100 }, (_, i) =>
      i === 0 ? outsideFile : i === 1 ? outsideSubdir : join(outsideDir, `missing-${i}.txt`)
    )

    const results = await access.hostPathsExistRuntimeFiles('wt-1', paths, { filesOnly: true })

    expect(results).toHaveLength(100)
    expect(results[0]).toEqual({ exists: true })
    expect(results[1]).toEqual({ exists: false })
    expect(results[2]).toEqual({ exists: false })
    expect(resolveRuntimeFileTarget).toHaveBeenCalledTimes(1)
    expect(getRepos).not.toHaveBeenCalled()
    expect(getAllWorktreeMeta).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')('resolves symlinks to regular files', async () => {
    const { access } = createAccess()
    const outsideSymlink = join(outsideDir, 'report-link.html')
    await symlink(outsideFile, outsideSymlink)

    const results = await access.hostPathsExistRuntimeFiles('wt-1', [outsideSymlink], {
      filesOnly: true
    })

    expect(results).toEqual([{ exists: true }])
  })

  it.skipIf(process.platform === 'win32')(
    'rejects foreign Windows drive paths on POSIX with 0 stat calls',
    async () => {
      const { access } = createAccess()
      const statSpy = vi.spyOn(fsPromises, 'stat')
      try {
        const results = await access.hostPathsExistRuntimeFiles('wt-1', ['C:/report.txt'], {
          filesOnly: true
        })

        expect(results).toEqual([{ exists: false }])
        expect(statSpy).not.toHaveBeenCalled()
      } finally {
        statSpy.mockRestore()
      }
    }
  )

  it('refuses UNC, relative, and empty paths without throwing', async () => {
    const { access } = createAccess()

    const results = await access.hostPathsExistRuntimeFiles(
      'wt-1',
      [
        '',
        'relative/file.txt',
        '//server/share/file.txt',
        '\\\\server\\share\\file.txt',
        missingFile,
        outsideFile
      ],
      { filesOnly: true }
    )

    expect(results).toEqual([
      { exists: false },
      { exists: false },
      { exists: false },
      { exists: false },
      { exists: false },
      { exists: true }
    ])
  })

  it('refuses tilde-prefixed rooted, drive, and UNC paths with 0 stat calls', async () => {
    const { access } = createAccess()
    const statSpy = vi.spyOn(fsPromises, 'stat')
    try {
      const results = await access.hostPathsExistRuntimeFiles(
        'wt-1',
        [
          '~///server/share/file.txt',
          '~/\\\\server\\share\\file.txt',
          '~\\\\server\\share\\file.txt',
          '~/C:/Windows/win.ini',
          '~\\/C:/Windows/win.ini',
          `~/${outsideFile}`
        ],
        { filesOnly: true }
      )

      expect(results).toEqual([
        { exists: false },
        { exists: false },
        { exists: false },
        { exists: false },
        { exists: false },
        { exists: false }
      ])
      expect(statSpy).not.toHaveBeenCalled()
    } finally {
      statSpy.mockRestore()
    }
  })

  it('refuses SSH workspaces', async () => {
    const { access } = createAccess({ executionHostId: 'ssh:ssh-1' })

    await expect(
      access.hostPathsExistRuntimeFiles('wt-1', [outsideFile], { filesOnly: true })
    ).rejects.toThrow(SSH_OUTSIDE_WORKSPACE_UNSUPPORTED_MESSAGE)
  })
})
