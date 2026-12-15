import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join, win32 } from 'node:path'
import { tmpdir } from 'node:os'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { statWithoutArchiveLock } from '../../../filesystem/asar-transparent-fs'
import type { windowsFsPath } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerFilesystemReadHandlers } from './filesystem-read-handlers'
const {
  accessEvents,
  guardedWslRoots,
  wokenDistros,
  guardBarriers,
  resolutionBarriers,
  statBarriers,
  statEvents,
  statResultHolder,
  windowsFsPaths,
  guardWslUncPathAccess,
  resolveDesktopAuthorizedPath,
  resolveLocalFileRequestPath
} = vi.hoisted(() => {
  const accessEvents: string[] = []
  const guardedWslRoots = new Set<string>()
  const wokenDistros = new Set<string>()
  const guardBarriers = new Map<
    string,
    { entered: () => void; resume: Promise<void>; error?: Error }
  >()
  const resolutionBarriers = new Map<
    string,
    { entered: () => void; resume: Promise<void>; error?: Error }
  >()
  const statBarriers = new Map<
    string,
    { entered: () => void; resume: Promise<void>; error?: Error }
  >()
  const statEvents: string[] = []
  const statResultHolder: {
    value:
      | { size: number; mtimeMs: number; isDirectory: () => boolean; isFile: () => boolean }
      | undefined
  } = { value: undefined }
  const windowsFsPaths = new Map<string, string>()
  const getWslDistro = (path: string) =>
    path.match(/^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)/i)?.[1].toLowerCase()
  const wslUnverifiableError = () =>
    Object.assign(new Error('WSL distro is not running'), { code: 'WSL_DISTRO_UNVERIFIABLE' })
  return {
    accessEvents,
    guardedWslRoots,
    wokenDistros,
    guardBarriers,
    guardWslUncPathAccess: vi.fn(
      async <T>(path: string, access: () => Promise<T>, options?: { wake?: boolean }) => {
        accessEvents.push(`guard:${path}:${options?.wake === true}`)
        const barrier = guardBarriers.get(path)
        if (barrier) {
          barrier.entered()
          await barrier.resume
          if (barrier.error) {
            throw barrier.error
          }
        }
        const distro = getWslDistro(path)
        if (distro) {
          if (options?.wake === true) {
            wokenDistros.add(distro)
          }
          if (!wokenDistros.has(distro)) {
            throw wslUnverifiableError()
          }
          guardedWslRoots.add(path.toLowerCase())
        }
        return access()
      }
    ),
    resolveDesktopAuthorizedPath: vi.fn(async (path: string) => {
      accessEvents.push(`resolve:${path}`)
      const distro = getWslDistro(path)
      if (distro && !guardedWslRoots.has(path.toLowerCase()) && !windowsFsPaths.has(path)) {
        throw wslUnverifiableError()
      }
      return path
    }),
    resolveLocalFileRequestPath: vi.fn(async (path: string) => {
      accessEvents.push(`resolve:${path}`)
      const barrier = resolutionBarriers.get(path)
      if (barrier) {
        barrier.entered()
        await barrier.resume
        if (barrier.error) {
          throw barrier.error
        }
      }
      return path
    }),
    resolutionBarriers,
    statBarriers,
    statEvents,
    statResultHolder,
    windowsFsPaths
  }
})

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/orca-test', on: vi.fn(), isPackaged: false },
  shell: {},
  dialog: {},
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() }
}))

vi.mock('../access/local-file-access-resolution', () => ({
  resolveDesktopAuthorizedPath,
  resolveLocalFileRequestPath,
  resolveLocalListRequestPath: vi.fn(async (path: string) => path)
}))

vi.mock('../../../filesystem/asar-transparent-fs', async (importOriginal) => {
  const actual = await importOriginal<{ statWithoutArchiveLock: typeof statWithoutArchiveLock }>()
  return {
    ...actual,
    statWithoutArchiveLock: async (path: string) => {
      statEvents.push(path)
      accessEvents.push(`stat:${path}`)
      if (statResultHolder.value) {
        return statResultHolder.value as Awaited<ReturnType<typeof actual.statWithoutArchiveLock>>
      }
      const barrier = statBarriers.get(path)
      if (barrier) {
        barrier.entered()
        await barrier.resume
        if (barrier.error) {
          throw barrier.error
        }
      }
      return actual.statWithoutArchiveLock(path)
    }
  }
})

vi.mock('../../../wsl/filesystem/wsl-unc-drive-fs-path', async (importOriginal) => {
  const actual = await importOriginal<{ windowsFsPath: typeof windowsFsPath }>()
  return {
    ...actual,
    windowsFsPath: (path: string) => windowsFsPaths.get(path) ?? actual.windowsFsPath(path)
  }
})

vi.mock('../../../wsl/filesystem/wsl-unc-access-gate', () => ({
  assertWslUncPathRunning: vi.fn(),
  guardWslUncPathAccess
}))

type Handler = (...args: unknown[]) => unknown

let tempRoot: string | undefined

afterEach(async () => {
  accessEvents.length = 0
  guardedWslRoots.clear()
  wokenDistros.clear()
  guardBarriers.clear()
  resolutionBarriers.clear()
  statBarriers.clear()
  statEvents.length = 0
  statResultHolder.value = undefined
  windowsFsPaths.clear()
  guardWslUncPathAccess.mockClear()
  resolveDesktopAuthorizedPath.mockClear()
  resolveLocalFileRequestPath.mockClear()
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true })
    tempRoot = undefined
  }
})

async function createStatHandler(
  currentRoot: string
): Promise<{ handler: Handler; workspace: FolderWorkspace }> {
  const workspace = {
    id: 'workspace',
    projectGroupId: 'project',
    name: 'Workspace',
    folderPath: currentRoot
  } as FolderWorkspace
  const store = {
    getRepos: () => [],
    getFolderWorkspace: (id: string) => (id === workspace.id ? workspace : undefined),
    getFolderWorkspaces: () => [workspace],
    getProjectGroups: () => [],
    getSettings: () => ({})
  }
  const handlers = new Map<string, Handler>()
  registerFilesystemReadHandlers(
    { store } as never,
    { handle: (name: string, listener: Handler) => handlers.set(name, listener) } as never
  )
  return { handler: handlers.get('fs:stat')!, workspace }
}

describe('local fs:stat workspace proof freshness', () => {
  it('keeps the stored alias root bound when authorization resolves it canonically', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-alias-root-proof-'))
    const canonicalRoot = join(tempRoot, 'canonical-workspace')
    const aliasRoot = join(tempRoot, 'workspace-link')
    const filePath = join(aliasRoot, 'note.md')
    await mkdir(canonicalRoot)
    await writeFile(join(canonicalRoot, 'note.md'), '# note')
    await symlink(canonicalRoot, aliasRoot, process.platform === 'win32' ? 'junction' : 'dir')
    resolveDesktopAuthorizedPath.mockImplementation(async (path: string) => {
      accessEvents.push(`resolve:${path}`)
      return path === aliasRoot ? canonicalRoot : path
    })
    const { handler: stat } = await createStatHandler(aliasRoot)
    const workspaceId = 'folder:workspace'

    await expect(
      stat(
        {},
        {
          filePath,
          workspaceId,
          workspaceProof: {
            workspaceId,
            executionHostId: 'local',
            expectedRootPath: aliasRoot,
            expectedFilePath: filePath
          },
          access: { kind: 'user-file' }
        }
      )
    ).resolves.toMatchObject({
      isFile: true,
      isInsideWorkspace: true,
      workspaceProofStatus: 'verified'
    })
  })

  it('returns stale before looking up a captured file that disappeared after its workspace moved', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-stale-stat-'))
    const capturedRoot = join(tempRoot, 'captured-workspace')
    const currentRoot = join(tempRoot, 'current-workspace')
    await mkdir(capturedRoot)
    await mkdir(currentRoot)
    const capturedFile = join(capturedRoot, 'note.md')
    const workspaceId = 'folder:workspace'
    const { handler: stat } = await createStatHandler(currentRoot)

    await expect(
      stat(
        {},
        {
          filePath: capturedFile,
          workspaceId,
          workspaceProof: {
            workspaceId,
            executionHostId: 'local',
            expectedRootPath: capturedRoot,
            expectedFilePath: capturedFile
          },
          access: { kind: 'user-file' }
        }
      )
    ).resolves.toMatchObject({
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })
    expect(resolveLocalFileRequestPath).not.toHaveBeenCalled()
  })

  it('returns stale before touching an already-moved WSL workspace root', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-wsl-proof-preflight-'))
    const workspaceRoot = '\\\\wsl.localhost\\MissingDistro\\home\\user\\workspace'
    const filePath = join(tempRoot, 'missing-after-workspace-move.md')
    const workspaceId = 'folder:workspace'
    const result = await createStatHandler(workspaceRoot)
    const stat = result.handler

    await expect(
      stat(
        {},
        {
          filePath,
          workspaceId,
          workspaceProof: {
            workspaceId,
            executionHostId: 'local',
            expectedRootPath: join(tempRoot, 'captured-workspace'),
            expectedFilePath: filePath
          },
          access: { kind: 'user-file' },
          wakeWslDistro: false
        }
      )
    ).resolves.toMatchObject({
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })

    expect(accessEvents).toEqual([])
    expect(guardWslUncPathAccess).not.toHaveBeenCalled()
    expect(resolveDesktopAuthorizedPath).not.toHaveBeenCalled()
    expect(resolveLocalFileRequestPath).not.toHaveBeenCalled()
  })

  it('keeps the guarded root snapshot when the workspace moves to WSL during the guard await', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-moving-wsl-proof-'))
    const capturedRoot = join(tempRoot, 'captured-workspace')
    const movedRoot = '\\\\wsl.localhost\\MovedDistro\\home\\user\\workspace'
    const filePath = join(tempRoot, 'note.md')
    await mkdir(capturedRoot)
    const result = await createStatHandler(capturedRoot)
    const stat = result.handler
    const workspace = result.workspace
    let enterGuard!: () => void
    let resumeGuard!: () => void
    const entered = new Promise<void>((resolve) => {
      enterGuard = resolve
    })
    const resume = new Promise<void>((resolve) => {
      resumeGuard = resolve
    })
    guardBarriers.set(capturedRoot, { entered: enterGuard, resume })
    const workspaceId = 'folder:workspace'

    const statPromise = stat(
      {},
      {
        filePath,
        workspaceId,
        workspaceProof: {
          workspaceId,
          executionHostId: 'local',
          expectedRootPath: capturedRoot,
          expectedFilePath: filePath
        },
        access: { kind: 'user-file' }
      }
    )
    await entered
    workspace.folderPath = movedRoot
    resumeGuard()

    await expect(statPromise).resolves.toMatchObject({
      size: 0,
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })
    expect(resolveDesktopAuthorizedPath).not.toHaveBeenCalledWith(movedRoot, expect.anything())
    expect(resolveLocalFileRequestPath).not.toHaveBeenCalled()
  })

  it('returns stale before resolving a file when its workspace moves during the file guard await', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-moving-wsl-file-proof-'))
    const capturedRoot = join(tempRoot, 'captured-workspace')
    const movedRoot = '\\\\wsl.localhost\\MovedDistro\\home\\user\\workspace'
    const filePath = join(tempRoot, 'note.md')
    await mkdir(capturedRoot)
    await writeFile(filePath, '# note')
    const result = await createStatHandler(capturedRoot)
    const stat = result.handler
    const workspace = result.workspace
    let enterGuard!: () => void
    let resumeGuard!: () => void
    const entered = new Promise<void>((resolve) => {
      enterGuard = resolve
    })
    const resume = new Promise<void>((resolve) => {
      resumeGuard = resolve
    })
    guardBarriers.set(filePath, { entered: enterGuard, resume })
    const workspaceId = 'folder:workspace'

    const statPromise = stat(
      {},
      {
        filePath,
        workspaceId,
        workspaceProof: {
          workspaceId,
          executionHostId: 'local',
          expectedRootPath: capturedRoot,
          expectedFilePath: filePath
        },
        access: { kind: 'user-file' }
      }
    )
    await entered
    workspace.folderPath = movedRoot
    resumeGuard()

    await expect(statPromise).resolves.toMatchObject({
      size: 0,
      isDirectory: false,
      isFile: false,
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale',
      mtime: 0
    })
    expect(resolveLocalFileRequestPath).not.toHaveBeenCalled()
  })

  it('returns stale when the workspace moves while file resolution is pending', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-moving-wsl-resolution-proof-'))
    const capturedRoot = join(tempRoot, 'captured-workspace')
    const movedRoot = join(tempRoot, 'moved-workspace')
    const filePath = join(tempRoot, 'missing.md')
    await mkdir(capturedRoot)
    const result = await createStatHandler(capturedRoot)
    const stat = result.handler
    const workspace = result.workspace
    let enterResolution!: () => void
    let resumeResolution!: () => void
    const entered = new Promise<void>((resolve) => {
      enterResolution = resolve
    })
    const resume = new Promise<void>((resolve) => {
      resumeResolution = resolve
    })
    resolutionBarriers.set(filePath, { entered: enterResolution, resume })
    const workspaceId = 'folder:workspace'

    const statPromise = stat(
      {},
      {
        filePath,
        workspaceId,
        workspaceProof: {
          workspaceId,
          executionHostId: 'local',
          expectedRootPath: capturedRoot,
          expectedFilePath: filePath
        },
        access: { kind: 'user-file' }
      }
    )
    await entered
    workspace.folderPath = movedRoot
    resumeResolution()

    await expect(statPromise).resolves.toMatchObject({
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })
    expect(statEvents).not.toContain(filePath)
  })

  it('returns stale when file stat fails after the captured workspace moves', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-moving-wsl-stat-error-proof-'))
    const capturedRoot = join(tempRoot, 'captured-workspace')
    const movedRoot = join(tempRoot, 'moved-workspace')
    const filePath = join(tempRoot, 'missing.md')
    await mkdir(capturedRoot)
    const result = await createStatHandler(capturedRoot)
    const stat = result.handler
    const workspace = result.workspace
    let enterStat!: () => void
    let resumeStat!: () => void
    const entered = new Promise<void>((resolve) => {
      enterStat = resolve
    })
    const resume = new Promise<void>((resolve) => {
      resumeStat = resolve
    })
    statBarriers.set(filePath, { entered: enterStat, resume })
    const workspaceId = 'folder:workspace'

    const statPromise = stat(
      {},
      {
        filePath,
        workspaceId,
        workspaceProof: {
          workspaceId,
          executionHostId: 'local',
          expectedRootPath: capturedRoot,
          expectedFilePath: filePath
        },
        access: { kind: 'user-file' }
      }
    )
    await entered
    workspace.folderPath = movedRoot
    resumeStat()

    await expect(statPromise).resolves.toMatchObject({
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })
    expect(statEvents).toContain(filePath)
  })

  it('returns stale when a stopped WSL preflight rejects after the workspace moves', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-moving-stopped-wsl-proof-'))
    const capturedRoot = String.raw`\\wsl.localhost\StoppedDistro\home\user\workspace`
    const movedRoot = join(tempRoot, 'moved-workspace')
    const filePath = join(tempRoot, 'note.md')
    const result = await createStatHandler(capturedRoot)
    const stat = result.handler
    const workspace = result.workspace
    let enterGuard!: () => void
    let resumeGuard!: () => void
    const entered = new Promise<void>((resolve) => {
      enterGuard = resolve
    })
    const resume = new Promise<void>((resolve) => {
      resumeGuard = resolve
    })
    guardBarriers.set(capturedRoot, {
      entered: enterGuard,
      resume,
      error: Object.assign(new Error('distro stopped'), { code: 'WSL_DISTRO_STOPPED' })
    })
    const workspaceId = 'folder:workspace'

    const statPromise = stat(
      {},
      {
        filePath,
        workspaceId,
        workspaceProof: {
          workspaceId,
          executionHostId: 'local',
          expectedRootPath: capturedRoot,
          expectedFilePath: filePath
        },
        access: { kind: 'user-file' },
        wakeWslDistro: false
      }
    )
    await entered
    workspace.folderPath = movedRoot
    resumeGuard()

    await expect(statPromise).resolves.toMatchObject({
      isInsideWorkspace: false,
      workspaceProofStatus: 'stale'
    })
    expect(resolveLocalFileRequestPath).not.toHaveBeenCalled()
  })

  it('preserves a stopped WSL preflight refusal while the workspace remains current', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-stopped-wsl-current-proof-'))
    const capturedRoot = String.raw`\\wsl.localhost\StoppedDistro\home\user\workspace`
    const filePath = join(tempRoot, 'note.md')
    const result = await createStatHandler(capturedRoot)
    const stat = result.handler
    const stoppedError = Object.assign(new Error('distro stopped'), {
      code: 'WSL_DISTRO_STOPPED'
    })
    let enterGuard!: () => void
    let resumeGuard!: () => void
    const entered = new Promise<void>((resolve) => {
      enterGuard = resolve
    })
    const resume = new Promise<void>((resolve) => {
      resumeGuard = resolve
    })
    guardBarriers.set(capturedRoot, { entered: enterGuard, resume, error: stoppedError })
    const workspaceId = 'folder:workspace'

    const statPromise = stat(
      {},
      {
        filePath,
        workspaceId,
        workspaceProof: {
          workspaceId,
          executionHostId: 'local',
          expectedRootPath: capturedRoot,
          expectedFilePath: filePath
        },
        access: { kind: 'user-file' },
        wakeWslDistro: false
      }
    )
    await entered
    resumeGuard()

    await expect(statPromise).rejects.toBe(stoppedError)
  })

  it('passes an explicit wake request to the selected WSL root guard', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-wsl-proof-wake-'))
    const workspaceRoot = '\\\\wsl.localhost\\Ubuntu\\home\\user\\workspace'
    const filePath = join(tempRoot, 'missing.md')
    const result = await createStatHandler(workspaceRoot)
    const stat = result.handler
    const workspaceId = 'folder:workspace'

    await expect(
      stat(
        {},
        {
          filePath,
          workspaceId,
          workspaceProof: {
            workspaceId,
            executionHostId: 'local',
            expectedRootPath: workspaceRoot,
            expectedFilePath: filePath
          },
          access: { kind: 'user-file' },
          wakeWslDistro: true
        }
      )
    ).rejects.toMatchObject({ code: 'ENOENT' })

    expect(guardWslUncPathAccess).toHaveBeenCalledWith(workspaceRoot, expect.any(Function), {
      wake: true
    })
    expect(wokenDistros).toEqual(new Set(['ubuntu']))
  })

  it('does not wake a distro when explicit-wake metadata I/O maps drvfs to a native drive', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-wsl-drvfs-wake-proof-'))
    const workspaceRoot = String.raw`\\wsl.localhost\Ubuntu\mnt\c\orca\synthetic-workspace`
    const nativeWorkspaceRoot = join(tempRoot, 'native-workspace')
    const filePath = `${workspaceRoot}\\missing.md`
    const nativeFilePath = join(nativeWorkspaceRoot, 'missing.md')
    await mkdir(nativeWorkspaceRoot)
    windowsFsPaths.set(workspaceRoot, nativeWorkspaceRoot)
    windowsFsPaths.set(filePath, nativeFilePath)
    const result = await createStatHandler(workspaceRoot)
    const stat = result.handler
    const workspaceId = 'folder:workspace'

    await expect(
      stat(
        {},
        {
          filePath,
          workspaceId,
          workspaceProof: {
            workspaceId,
            executionHostId: 'local',
            expectedRootPath: workspaceRoot,
            expectedFilePath: filePath
          },
          access: { kind: 'user-file' },
          wakeWslDistro: true
        }
      )
    ).rejects.toMatchObject({ code: 'ENOENT' })

    expect(wokenDistros).toEqual(new Set())
    expect(
      guardWslUncPathAccess.mock.calls.every(([path]) => !String(path).startsWith('\\\\'))
    ).toBe(true)
  })

  it('keeps unscoped local file stats and ordinary ENOENT behavior', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'orca-local-unscoped-stat-'))
    const filePath = join(tempRoot, 'note.md')
    const missingPath = join(tempRoot, 'missing.md')
    await writeFile(filePath, '# note')
    const { handler: stat } = await createStatHandler(tempRoot)

    await expect(stat({}, { filePath, access: { kind: 'user-file' } })).resolves.toMatchObject({
      isFile: true,
      isDirectory: false
    })
    await expect(
      stat({}, { filePath: missingPath, access: { kind: 'user-file' } })
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('normalizes equivalent WSL UNC spellings before guarding and resolving stats', async () => {
    const fakeStats = {
      size: 4,
      mtimeMs: 1,
      isDirectory: () => false,
      isFile: () => true
    }
    statResultHolder.value = fakeStats
    const { handler: stat } = await createStatHandler('unused')
    const cases = [
      {
        requested: String.raw`\\wsl.localhost\Distro\mnt\c\..\..\home\file.md`,
        normalized: win32.resolve(String.raw`\\wsl.localhost\Distro\mnt\c\..\..\home\file.md`)
      },
      {
        requested: String.raw`\\wsl$\Distro\mnt\c\..\..\home\file.md`,
        normalized: win32.resolve(String.raw`\\wsl$\Distro\mnt\c\..\..\home\file.md`)
      }
    ]

    for (const { requested, normalized } of cases) {
      accessEvents.length = 0
      statEvents.length = 0
      wokenDistros.clear()
      guardWslUncPathAccess.mockClear()
      resolveLocalFileRequestPath.mockClear()

      await expect(
        stat({}, { filePath: requested, access: { kind: 'user-file' } })
      ).rejects.toMatchObject({ code: 'WSL_DISTRO_UNVERIFIABLE' })
      expect(guardWslUncPathAccess).toHaveBeenCalledWith(normalized, expect.any(Function), {
        wake: false
      })
      expect(resolveLocalFileRequestPath).not.toHaveBeenCalled()
      expect(statEvents).toEqual([])

      accessEvents.length = 0
      statEvents.length = 0
      wokenDistros.clear()
      guardWslUncPathAccess.mockClear()
      resolveLocalFileRequestPath.mockClear()

      await expect(
        stat({}, { filePath: requested, access: { kind: 'user-file' }, wakeWslDistro: true })
      ).resolves.toMatchObject({ isFile: true, isDirectory: false })
      expect(guardWslUncPathAccess).toHaveBeenCalledWith(normalized, expect.any(Function), {
        wake: true
      })
      expect(resolveLocalFileRequestPath).toHaveBeenCalledWith(
        normalized,
        { kind: 'user-file' },
        expect.anything()
      )
      expect(accessEvents).toEqual([
        `guard:${normalized}:true`,
        `resolve:${normalized}`,
        `stat:${normalized}`
      ])
      expect(statEvents).toEqual([normalized])
    }
  })
})
