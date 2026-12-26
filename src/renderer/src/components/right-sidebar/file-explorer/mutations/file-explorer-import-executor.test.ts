import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImportItemResult } from '../../../../../../shared/file-import/filesystem-import-result'
import type { Translate } from '@/i18n/use-translate'
import type { FileExplorerOperationGuard } from '../navigation/file-explorer-operation-owner'
import { runFileExplorerExternalImport } from './file-explorer-import-executor'

const importExternalPathsMock = vi.fn()
vi.mock('@/runtime/files/imports/runtime-file-import-client', () => ({
  importExternalPathsToRuntime: (...args: unknown[]) => importExternalPathsMock(...args)
}))

const toastErrorMock = vi.fn()
vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) }
}))

const GUARD_ROUTE = {
  target: { kind: 'local' },
  connectionId: 'conn-1',
  expectedExecutionHostId: 'local',
  expectedSshTargetId: 'ssh-1',
  expectedSshConnectionGeneration: 3
} as const

/** Mirrors the guard contract from file-explorer-operation-owner without store wiring. */
const guardMock: FileExplorerOperationGuard = {
  route: GUARD_ROUTE,
  assertCurrent: vi.fn(() => GUARD_ROUTE)
}

/** Interpolates {{placeholders}} so count-bearing toast titles render like production. */
const translateStub: Translate = (_key, fallback, options) => {
  let text = fallback
  if (options) {
    for (const [name, value] of Object.entries(options)) {
      text = text.replaceAll(`{{${name}}}`, String(value))
    }
  }
  return text
}

function importedResult(sourcePath: string, destPath: string): ImportItemResult {
  return { sourcePath, status: 'imported', destPath, kind: 'file', renamed: false }
}

function runExecutor(overrides: Partial<Parameters<typeof runFileExplorerExternalImport>[0]> = {}) {
  return runFileExplorerExternalImport({
    worktreeId: 'wt-1',
    worktreePath: '/repo',
    destinationDir: '/repo/src',
    guard: guardMock,
    sourcePaths: ['/os/a.png'],
    refreshDir: vi.fn(),
    setSelectedPath: vi.fn(),
    getShown: () => ({ worktreeId: 'wt-1', displayRootPath: '/repo' }),
    t: translateStub,
    ...overrides
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  guardMock.assertCurrent = vi.fn(() => GUARD_ROUTE)
  importExternalPathsMock.mockResolvedValue({ results: [] })
})

describe('runFileExplorerExternalImport', () => {
  it('imports through the runtime client with the guarded route and destination', async () => {
    importExternalPathsMock.mockResolvedValue({
      results: [importedResult('/os/a.png', '/repo/src/a.png')]
    })

    await runExecutor()

    expect(guardMock.assertCurrent).toHaveBeenCalled()
    expect(importExternalPathsMock).toHaveBeenCalledTimes(1)
    const [context, sourcePaths, destinationDir, options] = importExternalPathsMock.mock.calls[0]
    expect(context.target).toBe(GUARD_ROUTE.target)
    expect(context.worktreeId).toBe('wt-1')
    expect(context.worktreePath).toBe('/repo')
    expect(context.connectionId).toBe('conn-1')
    expect(context.expectedExecutionHostId).toBe('local')
    expect(context.expectedSshTargetId).toBe('ssh-1')
    expect(context.expectedSshConnectionGeneration).toBe(3)
    expect(sourcePaths).toEqual(['/os/a.png'])
    expect(destinationDir).toBe('/repo/src')
    expect(options?.assertCurrent).toBe(guardMock.assertCurrent)
  })

  it('refreshes the destination and selects the first imported path', async () => {
    importExternalPathsMock.mockResolvedValue({
      results: [
        importedResult('/os/a.png', '/repo/src/a.png'),
        importedResult('/os/b.png', '/repo/src/b.png')
      ]
    })
    const refreshDir = vi.fn()
    const setSelectedPath = vi.fn()

    await runExecutor({ refreshDir, setSelectedPath })

    expect(refreshDir).toHaveBeenCalledWith('/repo/src')
    expect(setSelectedPath).toHaveBeenCalledTimes(1)
    expect(setSelectedPath).toHaveBeenCalledWith('/repo/src/a.png')
  })

  it('keeps the selection silent when the shown worktree changed during the import', async () => {
    importExternalPathsMock.mockResolvedValue({
      results: [importedResult('/os/a.png', '/repo/src/a.png')]
    })
    const setSelectedPath = vi.fn()

    await runExecutor({
      setSelectedPath,
      getShown: () => ({ worktreeId: 'wt-2', displayRootPath: '/repo' })
    })

    expect(setSelectedPath).not.toHaveBeenCalled()
  })

  it('keeps the selection silent when the imported path lands outside the shown display root', async () => {
    importExternalPathsMock.mockResolvedValue({
      results: [importedResult('/os/a.png', '/repo/src/a.png')]
    })
    const setSelectedPath = vi.fn()

    await runExecutor({
      setSelectedPath,
      getShown: () => ({ worktreeId: 'wt-1', displayRootPath: '/other' })
    })

    expect(setSelectedPath).not.toHaveBeenCalled()
  })

  it('selects nothing when no item was imported', async () => {
    importExternalPathsMock.mockResolvedValue({ results: [] })
    const setSelectedPath = vi.fn()

    await runExecutor({ setSelectedPath })

    expect(setSelectedPath).not.toHaveBeenCalled()
  })

  it('toasts a failure count when some items failed', async () => {
    importExternalPathsMock.mockResolvedValue({
      results: [
        importedResult('/os/a.png', '/repo/src/a.png'),
        { sourcePath: '/os/b.png', status: 'failed', reason: 'disk full' }
      ]
    })

    const results = await runExecutor()

    expect(toastErrorMock).toHaveBeenCalledTimes(1)
    expect(toastErrorMock.mock.calls[0][0]).toBe('Failed to import 1 files.')
    expect(results).toHaveLength(2)
  })

  it('toasts a skipped count only when nothing was imported', async () => {
    importExternalPathsMock.mockResolvedValue({
      results: [{ sourcePath: '/os/b.png', status: 'skipped', reason: 'missing' }]
    })

    await runExecutor()

    expect(toastErrorMock).toHaveBeenCalledTimes(1)
    expect(toastErrorMock.mock.calls[0][0]).toBe('Skipped 1 files.')

    toastErrorMock.mockClear()
    importExternalPathsMock.mockResolvedValue({
      results: [
        importedResult('/os/a.png', '/repo/src/a.png'),
        { sourcePath: '/os/b.png', status: 'skipped', reason: 'missing' }
      ]
    })

    await runExecutor()

    expect(toastErrorMock).not.toHaveBeenCalled()
  })

  it('reports an import failure and skips the refresh when the guard refuses the session', async () => {
    guardMock.assertCurrent = vi.fn(() => {
      throw new Error('stale session')
    })
    const refreshDir = vi.fn()

    const results = await runExecutor({ refreshDir })

    expect(toastErrorMock).toHaveBeenCalledTimes(1)
    expect(refreshDir).not.toHaveBeenCalled()
    expect(importExternalPathsMock).not.toHaveBeenCalled()
    expect(results).toEqual([])
  })

  it('reports an import failure when the runtime import throws', async () => {
    importExternalPathsMock.mockRejectedValue(new Error('upload failed'))
    const refreshDir = vi.fn()

    const results = await runExecutor({ refreshDir })

    expect(toastErrorMock).toHaveBeenCalledTimes(1)
    expect(refreshDir).not.toHaveBeenCalled()
    expect(results).toEqual([])
  })
})
