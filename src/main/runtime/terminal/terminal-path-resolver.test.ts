import { mkdtempSync, mkdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { invalidateAuthorizedRootsCache } from '../../ipc/worktrees/removal/registered-worktree-roots-cache'
import { partialRuntimeStore } from '../construction/test-context/runtime-store-partial-fixture'
import type { ResolvedRuntimeFileTarget, ResolvedRuntimeFileWorktree } from '../files/file-target'
import { RuntimeTerminalPathResolver } from './terminal-path-resolver'

describe('RuntimeTerminalPathResolver', () => {
  let rootDir: string
  let workspaceDir: string
  let outsideDir: string
  let outsideFile: string
  let outsideSubdir: string
  let missingFile: string

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-terminal-path-resolver-')))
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

  function createResolver() {
    const resolveAbsoluteFileGrant = vi.fn(
      async (args: { worktreeId: string; absolutePath: string }) => ({
        worktree: args.worktreeId,
        relativePath: null,
        absolutePath: args.absolutePath,
        exists: true,
        isDirectory: false,
        openTarget: {
          kind: 'absolute-file' as const,
          provider: 'local' as const,
          absolutePath: args.absolutePath,
          grantId: 'grant-1'
        }
      })
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveTerminalPath reads only worktree id, path, and executionHostId on this target.
    const target = {
      worktree: {
        id: 'wt-1',
        path: workspaceDir
      },
      executionHostId: 'local'
    } as ResolvedRuntimeFileTarget
    const resolver = new RuntimeTerminalPathResolver(
      {
        requireStore: vi.fn(),
        resolveRuntimeFileTarget: vi.fn(async () => target)
      },
      { resolveAbsoluteFileGrant }
    )
    return { resolver, resolveAbsoluteFileGrant }
  }

  it('stats existing out-of-workspace files in existenceOnly mode without minting a grant', async () => {
    const { resolver, resolveAbsoluteFileGrant } = createResolver()

    const result = await resolver.resolveTerminalPath(
      'wt-1',
      outsideFile,
      null,
      'client-1',
      null,
      true,
      null,
      true
    )

    expect(result).toEqual({
      worktree: 'wt-1',
      relativePath: null,
      absolutePath: outsideFile,
      exists: true,
      isDirectory: false
    })
    expect(resolveAbsoluteFileGrant).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')(
    'resolves symlinks in existenceOnly mode without minting a grant',
    async () => {
      const { resolver, resolveAbsoluteFileGrant } = createResolver()
      const outsideSymlink = join(outsideDir, 'report-link.html')
      await symlink(outsideFile, outsideSymlink)

      const symlinkResult = await resolver.resolveTerminalPath(
        'wt-1',
        outsideSymlink,
        null,
        'client-1',
        null,
        true,
        null,
        true
      )
      expect(symlinkResult).toEqual({
        worktree: 'wt-1',
        relativePath: null,
        absolutePath: outsideFile,
        exists: true,
        isDirectory: false
      })
      expect(resolveAbsoluteFileGrant).not.toHaveBeenCalled()
    }
  )

  it('resolves directories and missing out-of-workspace paths in existenceOnly mode without minting a grant', async () => {
    const { resolver, resolveAbsoluteFileGrant } = createResolver()

    const dirResult = await resolver.resolveTerminalPath(
      'wt-1',
      outsideSubdir,
      null,
      'client-1',
      null,
      true,
      null,
      true
    )
    expect(dirResult).toEqual({
      worktree: 'wt-1',
      relativePath: null,
      absolutePath: outsideSubdir,
      exists: true,
      isDirectory: true
    })

    const missingResult = await resolver.resolveTerminalPath(
      'wt-1',
      missingFile,
      null,
      'client-1',
      null,
      true,
      null,
      true
    )
    expect(missingResult).toEqual({
      worktree: 'wt-1',
      relativePath: null,
      absolutePath: missingFile,
      exists: false,
      isDirectory: false
    })

    expect(resolveAbsoluteFileGrant).not.toHaveBeenCalled()
  })

  it.skipIf(process.platform === 'win32')(
    'rejects non-regular entries in existenceOnly mode instead of reporting them absent',
    async () => {
      const { resolver, resolveAbsoluteFileGrant } = createResolver()

      await expect(
        resolver.resolveTerminalPath('wt-1', '/dev/null', null, 'client-1', null, true, null, true)
      ).rejects.toThrow()
      expect(resolveAbsoluteFileGrant).not.toHaveBeenCalled()
    }
  )

  it('still mints a grant on the open path when existenceOnly is omitted', async () => {
    const { resolver, resolveAbsoluteFileGrant } = createResolver()

    const result = await resolver.resolveTerminalPath('wt-1', outsideFile, null, 'client-1')

    expect(resolveAbsoluteFileGrant).toHaveBeenCalledWith({
      worktreeId: 'wt-1',
      absolutePath: outsideFile,
      clientId: 'client-1'
    })
    expect(result.openTarget?.kind).toBe('absolute-file')
  })
})

describe('RuntimeTerminalPathResolver taskFolderRoot fallback', () => {
  let rootDir: string
  let taskRoot: string
  let repoDir: string

  beforeEach(() => {
    invalidateAuthorizedRootsCache()
    rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'orca-terminal-path-resolver-')))
    installFakeAppEnvironment({ getPath: (name) => join(rootDir, '.orca-app', name) })
    taskRoot = join(rootDir, 'improve-mobile-chat-ui')
    repoDir = join(taskRoot, 'orca')
    mkdirSync(join(taskRoot, 'mobile-chat-review'), { recursive: true })
    mkdirSync(join(repoDir, 'src'), { recursive: true })
    writeFileSync(join(taskRoot, 'mobile-chat-review', 'grouping.html'), '<html></html>')
    writeFileSync(join(repoDir, 'src', 'index.ts'), 'export {}\n')
  })

  afterEach(() => {
    rmSync(rootDir, { recursive: true, force: true })
  })

  function createResolver(taskFolderRoot?: string) {
    const git = {
      path: repoDir,
      head: 'abc123',
      branch: 'refs/heads/feat',
      isBare: false,
      isMainWorktree: false
    }
    const meta = {
      displayName: 'improve-mobile-chat-ui',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      ...(taskFolderRoot !== undefined ? { taskFolderRoot } : {})
    }
    const worktree: ResolvedRuntimeFileWorktree = {
      id: `repo-1::${repoDir}`,
      repoId: 'repo-1',
      ...git,
      ...meta,
      git
    }
    const resolveAbsoluteFileGrant = vi.fn(async ({ absolutePath }: { absolutePath: string }) => {
      statSync(absolutePath)
      return {
        worktree: worktree.id,
        relativePath: null,
        absolutePath,
        exists: true,
        isDirectory: false,
        openTarget: {
          kind: 'absolute-file' as const,
          provider: 'local' as const,
          absolutePath,
          grantId: 'grant-1',
          byteLength: 13
        }
      }
    })
    const store = partialRuntimeStore({
      getProjectGroups: () => [],
      getProjects: () => [],
      getRepos: () => [
        {
          id: 'repo-1',
          path: repoDir,
          displayName: 'orca',
          badgeColor: '#000000',
          addedAt: 0
        }
      ],
      getAllWorktreeMeta: () => ({
        [worktree.id]: meta
      })
    })
    const resolver = new RuntimeTerminalPathResolver(
      {
        requireStore: () => store,
        resolveRuntimeFileTarget: async () => ({
          worktree,
          executionHostId: 'local'
        })
      },
      { resolveAbsoluteFileGrant }
    )
    return { resolver, resolveAbsoluteFileGrant }
  }

  it('resolves native-chat relative paths against trimmed taskFolderRoot when no cwd is passed', async () => {
    const { resolver } = createResolver(`  ${taskRoot}/  `)
    const result = await resolver.resolveTerminalPath(
      `id:repo-1::${repoDir}`,
      './mobile-chat-review/grouping.html',
      undefined,
      'client-1',
      undefined,
      false,
      { tabId: 'tab-1', sessionId: 'sess-1' }
    )
    expect(result.exists).toBe(true)
    expect(result.absolutePath).toBe(join(taskRoot, 'mobile-chat-review', 'grouping.html'))
    expect(result.openTarget?.kind).toBe('absolute-file')
  })

  it('falls back to worktree.path for native-chat repo-relative paths not present at taskFolderRoot', async () => {
    const { resolver } = createResolver(taskRoot)
    const result = await resolver.resolveTerminalPath(
      `id:repo-1::${repoDir}`,
      'src/index.ts',
      undefined,
      'client-1',
      undefined,
      false,
      { tabId: 'tab-1', sessionId: 'sess-1' }
    )
    expect(result.exists).toBe(true)
    expect(result.relativePath).toBe('src/index.ts')
    expect(result.absolutePath).toBe(join(repoDir, 'src', 'index.ts'))
    expect(result.openTarget?.kind).toBe('worktree-file')
  })

  it('does not use taskFolderRoot when nativeChatContext is absent', async () => {
    const { resolver, resolveAbsoluteFileGrant } = createResolver(taskRoot)
    const result = await resolver.resolveTerminalPath(
      `id:repo-1::${repoDir}`,
      './mobile-chat-review/grouping.html'
    )
    expect(result.exists).toBe(false)
    expect(result.absolutePath).toBe(join(repoDir, 'mobile-chat-review', 'grouping.html'))
    expect(resolveAbsoluteFileGrant).not.toHaveBeenCalled()
  })

  it('honors explicit cwd instead of taskFolderRoot', async () => {
    const { resolver, resolveAbsoluteFileGrant } = createResolver(taskRoot)
    const result = await resolver.resolveTerminalPath(
      `id:repo-1::${repoDir}`,
      'src/index.ts',
      repoDir,
      'client-1',
      undefined,
      false,
      { tabId: 'tab-1', sessionId: 'sess-1' }
    )
    expect(result.exists).toBe(true)
    expect(result.relativePath).toBe('src/index.ts')
    expect(resolveAbsoluteFileGrant).not.toHaveBeenCalled()
  })

  it('ignores non-ancestor taskFolderRoot', async () => {
    const unrelated = join(rootDir, 'other')
    mkdirSync(join(unrelated, 'mobile-chat-review'), { recursive: true })
    writeFileSync(join(unrelated, 'mobile-chat-review', 'grouping.html'), '<html></html>')
    const { resolver } = createResolver(unrelated)
    const result = await resolver.resolveTerminalPath(
      `id:repo-1::${repoDir}`,
      './mobile-chat-review/grouping.html',
      undefined,
      'client-1',
      undefined,
      false,
      { tabId: 'tab-1', sessionId: 'sess-1' }
    )
    expect(result.exists).toBe(false)
  })
})
