import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as WslUncDriveFsPathModule from '../../wsl/filesystem/wsl-unc-drive-fs-path'
import {
  hasPositiveRegularFileMetadata,
  isCanonicalFileOwnedByWorkspace,
  isCanonicalFileInsideWorkspace
} from './workspace-file-proof'

const {
  resolveWslGuestRealDirAsync,
  realpathAcrossWslDriveMountMock,
  realpathAcrossWslDriveMountOriginal
} = vi.hoisted(() => ({
  resolveWslGuestRealDirAsync: vi.fn(async (_distro: string, linuxPath: string) => linuxPath),
  realpathAcrossWslDriveMountMock: vi.fn(),
  realpathAcrossWslDriveMountOriginal: vi.fn()
}))
vi.mock('../../wsl/filesystem/unc-path-access', () => ({
  resolveWslGuestRealDirAsync
}))
vi.mock('../../wsl/filesystem/wsl-unc-drive-fs-path', async (importOriginal) => {
  const actual = await importOriginal<typeof WslUncDriveFsPathModule>()
  realpathAcrossWslDriveMountOriginal.mockImplementation((path: string) =>
    actual.realpathAcrossWslDriveMount(path)
  )
  realpathAcrossWslDriveMountMock.mockImplementation((path: string) =>
    realpathAcrossWslDriveMountOriginal(path)
  )
  return { ...actual, realpathAcrossWslDriveMount: realpathAcrossWslDriveMountMock }
})

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
const originalHostPlatform = process.platform

let tempRoot: string | undefined

afterEach(async () => {
  Object.defineProperty(process, 'platform', originalPlatformDescriptor)
  resolveWslGuestRealDirAsync.mockClear()
  resolveWslGuestRealDirAsync.mockImplementation(
    async (_distro: string, linuxPath: string) => linuxPath
  )
  realpathAcrossWslDriveMountMock.mockClear()
  realpathAcrossWslDriveMountMock.mockImplementation((path: string) =>
    realpathAcrossWslDriveMountOriginal(path)
  )
  realpathAcrossWslDriveMountOriginal.mockClear()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = undefined
  }
})

async function createFixture(): Promise<{ root: string; file: string }> {
  tempRoot = await realpath(await mkdtemp(join(tmpdir(), 'orca-workspace-file-proof-')))
  const root = join(tempRoot, 'workspace')
  await mkdir(root)
  const file = join(root, 'note.md')
  await writeFile(file, '# note')
  return { root, file }
}

describe('workspace file proof', () => {
  it('allows aliases of the selected workspace identity', async () => {
    const { root, file } = await createFixture()
    const alias = join(tempRoot!, 'workspace-alias')
    await symlink(root, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const selected = {
      workspaceId: 'workspace-1',
      executionHostId: 'local' as const,
      rootPath: alias
    }

    await expect(
      isCanonicalFileOwnedByWorkspace(file, selected, [selected, { ...selected, rootPath: root }])
    ).resolves.toBe(true)
  })

  it('rejects an outside file reached through a junction inside the selected workspace', async () => {
    const { root } = await createFixture()
    const outside = join(tempRoot!, 'outside')
    const alias = join(root, 'alias')
    await mkdir(outside)
    await writeFile(join(outside, 'note.md'), 'outside')
    await symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir')
    const selected = {
      workspaceId: 'workspace-1',
      executionHostId: 'local' as const,
      rootPath: root
    }

    await expect(
      isCanonicalFileOwnedByWorkspace(join(alias, 'note.md'), selected, [selected])
    ).resolves.toBe(false)
  })

  it('allows a selected nested workspace and rejects its ancestor for a nested file', async () => {
    const { root } = await createFixture()
    const nested = join(root, 'nested')
    await mkdir(nested)
    const file = join(nested, 'inside.md')
    await writeFile(file, 'nested')
    const outerWorkspace = {
      workspaceId: 'outer',
      executionHostId: 'local' as const,
      rootPath: root
    }
    const nestedWorkspace = {
      workspaceId: 'nested',
      executionHostId: 'local' as const,
      rootPath: nested
    }

    await expect(
      isCanonicalFileOwnedByWorkspace(file, nestedWorkspace, [outerWorkspace, nestedWorkspace])
    ).resolves.toBe(true)
    await expect(
      isCanonicalFileOwnedByWorkspace(file, outerWorkspace, [outerWorkspace, nestedWorkspace])
    ).resolves.toBe(false)
  })

  it('rejects equal canonical roots registered to distinct workspace identities', async () => {
    const { root, file } = await createFixture()
    const selected = {
      workspaceId: 'workspace-1',
      executionHostId: 'local' as const,
      rootPath: root
    }
    const other = {
      workspaceId: 'workspace-2',
      executionHostId: 'local' as const,
      rootPath: root
    }

    await expect(isCanonicalFileOwnedByWorkspace(file, selected, [selected, other])).resolves.toBe(
      false
    )
  })

  it('proves an existing regular file under the exact workspace root', async () => {
    const { root, file } = await createFixture()

    await expect(isCanonicalFileInsideWorkspace(file, root)).resolves.toBe(true)
  })

  it('rejects sibling and nested workspace roots that also contain the file', async () => {
    const { root, file } = await createFixture()
    const sibling = join(tempRoot!, 'workspace-copy')
    const nested = join(root, 'nested')
    await mkdir(sibling)
    await mkdir(nested)
    const siblingFile = join(sibling, 'outside.md')
    await writeFile(siblingFile, 'sibling')
    await writeFile(join(nested, 'inside.md'), 'nested')

    await expect(isCanonicalFileInsideWorkspace(siblingFile, root)).resolves.toBe(false)
    await expect(isCanonicalFileInsideWorkspace(file, root, [sibling])).resolves.toBe(true)
    await expect(isCanonicalFileInsideWorkspace(file, root, [root])).resolves.toBe(false)
    await expect(
      isCanonicalFileInsideWorkspace(join(nested, 'inside.md'), root, [nested])
    ).resolves.toBe(false)
  })

  it('rejects path aliases whose canonical target escapes the workspace', async () => {
    const { root } = await createFixture()
    const outside = join(tempRoot!, 'outside')
    const outsideFile = join(outside, 'note.md')
    const alias = join(root, 'alias')
    await mkdir(outside)
    await writeFile(outsideFile, 'outside')
    await symlink(outside, alias, process.platform === 'win32' ? 'junction' : 'dir')

    await expect(isCanonicalFileInsideWorkspace(join(alias, 'note.md'), root)).resolves.toBe(false)
  })

  it('fails closed when the selected root or candidate is missing', async () => {
    const { root, file } = await createFixture()

    await expect(
      isCanonicalFileInsideWorkspace(file, join(tempRoot!, 'missing-root'))
    ).resolves.toBe(false)
    await expect(isCanonicalFileInsideWorkspace(join(root, 'missing.md'), root)).resolves.toBe(
      false
    )
  })

  it('requires explicit regular-file evidence from metadata', () => {
    expect(hasPositiveRegularFileMetadata({ isDirectory: false, isFile: true })).toBe(true)
    expect(hasPositiveRegularFileMetadata({ isDirectory: false })).toBe(false)
    expect(hasPositiveRegularFileMetadata({ isDirectory: false, isFile: false })).toBe(false)
    expect(hasPositiveRegularFileMetadata({ isDirectory: true, isFile: true })).toBe(false)
  })

  it('rejects a WSL UNC file from a different distro without resolving it in the selected distro', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' })
    let foreignDistroPathResolved = false
    resolveWslGuestRealDirAsync.mockImplementation(async (distro: string, linuxPath: string) => {
      if (distro === 'Ubuntu' && linuxPath === '/home/user/workspace/note.md') {
        foreignDistroPathResolved = true
      }
      return linuxPath
    })

    await expect(
      isCanonicalFileInsideWorkspace(
        '\\\\wsl.localhost\\Debian\\home\\user\\workspace\\note.md',
        '\\\\wsl.localhost\\Ubuntu\\home\\user\\workspace'
      )
    ).resolves.toBe(false)

    expect(foreignDistroPathResolved).toBe(false)
  })

  it.skipIf(originalHostPlatform !== 'win32')(
    'preserves drvfs ownership aliases across WSL distro roots',
    async () => {
      Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' })
      let foreignDistroPathResolved = false
      resolveWslGuestRealDirAsync.mockImplementation(async (distro: string, linuxPath: string) => {
        if (distro === 'Debian') {
          foreignDistroPathResolved = true
        }
        return linuxPath
      })
      const { root, file } = await createFixture()
      const { toLinuxPath, toWindowsWslDrivePath, toWindowsWslUncPath } =
        await import('../../../shared/file-access/wsl-paths')
      const drvfsLinuxPath = toLinuxPath(root)
      const drvfsAlias = toWindowsWslUncPath(drvfsLinuxPath, 'Debian')
      expect(toWindowsWslDrivePath(drvfsLinuxPath)).toBe(root)
      const selected = {
        workspaceId: 'selected',
        executionHostId: 'local' as const,
        rootPath: root
      }
      const drvfsWorkspace = {
        workspaceId: 'drvfs-alias',
        executionHostId: 'local' as const,
        rootPath: drvfsAlias
      }

      await expect(isCanonicalFileOwnedByWorkspace(file, selected, [drvfsWorkspace])).resolves.toBe(
        false
      )

      expect(foreignDistroPathResolved).toBe(false)
    }
  )

  it('accepts a WSL UNC file from the selected distro', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' })

    await expect(
      isCanonicalFileInsideWorkspace(
        '\\\\wsl.localhost\\Ubuntu\\home\\user\\workspace\\note.md',
        '\\\\wsl.localhost\\Ubuntu\\home\\user\\workspace'
      )
    ).resolves.toBe(true)
  })

  it('does not let an unrelated stopped WSL root veto a normal local path', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' })
    const { root, file } = await createFixture()
    const foreignRoot = '\\\\wsl.localhost\\StoppedDistro\\home\\user\\workspace'

    await expect(isCanonicalFileInsideWorkspace(file, root, [foreignRoot])).resolves.toBe(true)

    expect(resolveWslGuestRealDirAsync).not.toHaveBeenCalled()
  })
  it('does not canonicalize a registered WSL root on an unrelated distro', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatformDescriptor, value: 'win32' })
    const { root, file } = await createFixture()
    const foreignRoot = '\\\\wsl.localhost\\StoppedDistro\\home\\user\\workspace'
    const selected = {
      workspaceId: 'local-workspace',
      executionHostId: 'local' as const,
      rootPath: root
    }
    const unrelated = {
      workspaceId: 'wsl-workspace',
      executionHostId: 'local' as const,
      rootPath: foreignRoot
    }
    let touchedForeignWslRoot = false
    realpathAcrossWslDriveMountMock.mockImplementation((path: string) => {
      if (path === foreignRoot) {
        touchedForeignWslRoot = true
        return Promise.resolve(path)
      }
      return realpathAcrossWslDriveMountOriginal(path)
    })

    await expect(isCanonicalFileOwnedByWorkspace(file, selected, [unrelated])).resolves.toBe(true)

    expect(touchedForeignWslRoot).toBe(false)
  })
})
