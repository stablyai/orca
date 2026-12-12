import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RuntimeTerminalPathResolver } from './terminal-path-resolver'
import type { ResolvedRuntimeFileTarget } from '../files/file-target'

describe('RuntimeTerminalPathResolver', () => {
  let rootDir: string
  let workspaceDir: string
  let outsideDir: string
  let outsideFile: string
  let outsideSubdir: string
  let outsideSymlink: string
  let missingFile: string

  beforeEach(async () => {
    rootDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-terminal-path-resolver-')))
    workspaceDir = join(rootDir, 'workspace')
    outsideDir = join(rootDir, 'outside')
    outsideFile = join(outsideDir, 'report.html')
    outsideSubdir = join(outsideDir, 'nested')
    outsideSymlink = join(outsideDir, 'report-link.html')
    missingFile = join(outsideDir, 'missing.html')
    await mkdir(workspaceDir, { recursive: true })
    await mkdir(outsideSubdir, { recursive: true })
    await writeFile(outsideFile, 'hello world')
    await symlink(outsideFile, outsideSymlink)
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

  it('resolves symlinks, directories, and missing out-of-workspace paths in existenceOnly mode without minting a grant', async () => {
    const { resolver, resolveAbsoluteFileGrant } = createResolver()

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
