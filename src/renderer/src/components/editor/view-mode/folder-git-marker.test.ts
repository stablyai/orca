// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import type { FolderWorkspacePathStatus } from '../../../../../shared/folder-workspaces/folder-workspace-path-status'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { fileHasGitBaseline } from './changes-mode-git-baseline'
import { folderGitRoot, useFolderGitMarkerPresent } from './folder-git-marker'

const readContext = vi.hoisted(() => vi.fn())
vi.mock('@/lib/editor/file-operations/editor-file-operation-owner', () => ({
  getEditorFileReadContext: readContext
}))

const readStatus = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<FolderWorkspacePathStatus>>()
)
vi.mock('@/store/folder-workspaces/folder-workspace-path-status-read', () => ({
  readFolderWorkspacePathStatus: readStatus
}))

function folderFile(root: string, overrides: Partial<OpenFile> = {}): OpenFile {
  return makeOpenFile({
    id: `${root}/src/a.ts`,
    filePath: `${root}/src/a.ts`,
    relativePath: 'src/a.ts',
    worktreeId: folderWorkspaceKey('docs'),
    ...overrides
  })
}

function renderMarker(file: OpenFile) {
  return renderHook(({ visible }) => useFolderGitMarkerPresent(file, visible), {
    initialProps: { visible: true }
  })
}

beforeEach(() => {
  readContext.mockReturnValue({ target: { kind: 'local' } })
})

afterEach(() => {
  cleanup()
  readStatus.mockReset()
  readContext.mockReset()
})

describe('folderGitRoot', () => {
  it('is the Changes root of a folder workspace tab', () => {
    expect(folderGitRoot(folderFile('/plain'))).toBe('/plain/')
    expect(
      folderGitRoot(
        folderFile('C:\\plain', { filePath: 'C:\\plain\\src\\a.ts', relativePath: 'src\\a.ts' })
      )
    ).toBe('C:\\plain\\')
  })

  it('skips repo worktrees and tabs that cannot show Changes', () => {
    expect(folderGitRoot(folderFile('/repo', { worktreeId: 'repo::/repo' }))).toBeNull()
    expect(folderGitRoot(folderFile('/plain', { mode: 'diff' }))).toBeNull()
    expect(folderGitRoot(folderFile('/plain', { isUntitled: true }))).toBeNull()
  })
})

describe('folder Git marker', () => {
  it('keeps Changes while the probe is pending and hides it once .git is missing', async () => {
    const file = folderFile('/plain')
    const probe = Promise.withResolvers<FolderWorkspacePathStatus>()
    readStatus.mockReturnValueOnce(probe.promise)
    const { result } = renderMarker(file)

    expect(result.current).toBeUndefined()
    expect(fileHasGitBaseline(useAppStore.getState(), file)).toBe(true)
    expect(readStatus).toHaveBeenCalledWith({ scope: 'path', path: '/plain/.git' }, null)
    await act(async () => probe.resolve({ path: '/plain/.git', exists: false, reason: 'missing' }))

    expect(result.current).toBe(false)
    expect(fileHasGitBaseline(useAppStore.getState(), file)).toBe(false)
  })

  it('counts a linked worktree .git file and keeps it across catalog wipes', async () => {
    const file = folderFile('/linked')
    readStatus.mockResolvedValue({ path: '/linked/.git', exists: false, reason: 'not-directory' })
    const { result, rerender } = renderMarker(file)
    await act(async () => {})
    expect(result.current).toBe(true)

    act(() => useAppStore.setState({ folderWorkspacePathStatuses: {} }))
    rerender({ visible: false })
    rerender({ visible: true })

    expect(result.current).toBe(true)
    expect(readStatus).toHaveBeenCalledTimes(1)
  })

  it('rechecks a missing marker on reveal and keeps it when the recheck is inconclusive', async () => {
    const file = folderFile('/recheck')
    readStatus.mockResolvedValueOnce({ path: '/recheck/.git', exists: false, reason: 'missing' })
    const { result, rerender } = renderMarker(file)
    await act(async () => {})
    expect(result.current).toBe(false)

    readStatus.mockResolvedValueOnce({
      path: '/recheck/.git',
      exists: false,
      reason: 'unavailable'
    })
    rerender({ visible: false })
    rerender({ visible: true })
    await act(async () => {})

    expect(readStatus).toHaveBeenLastCalledWith({ scope: 'path', path: '/recheck/.git' }, null)
    expect(result.current).toBe(false)
  })

  it('rechecks a missing marker on every reveal without writing shared path statuses', async () => {
    readStatus.mockResolvedValue({ path: '/no-git/.git', exists: false, reason: 'missing' })
    let pathStatusWrites = 0
    const unsubscribe = useAppStore.subscribe((state, previous) => {
      if (state.folderWorkspacePathStatuses !== previous.folderWorkspacePathStatuses) {
        pathStatusWrites += 1
      }
    })
    const { result, rerender } = renderMarker(folderFile('/no-git'))
    await act(async () => {})

    const reveals = 10
    for (let reveal = 0; reveal < reveals; reveal += 1) {
      rerender({ visible: false })
      rerender({ visible: true })
      await act(async () => {})
    }
    unsubscribe()

    expect(result.current).toBe(false)
    expect(readStatus).toHaveBeenCalledTimes(reveals + 1)
    expect(pathStatusWrites).toBe(0)
  })

  it('shares one pending probe per marker across panels and quick reveals', async () => {
    const probe = Promise.withResolvers<FolderWorkspacePathStatus>()
    readStatus.mockReturnValueOnce(probe.promise)
    const first = renderMarker(folderFile('/pending'))
    const second = renderMarker(folderFile('/pending', { id: 'second-tab' }))
    first.rerender({ visible: false })
    first.rerender({ visible: true })
    expect(readStatus).toHaveBeenCalledTimes(1)

    await act(async () => probe.resolve({ path: '/pending/.git', exists: true }))
    expect(first.result.current).toBe(true)
    expect(second.result.current).toBe(true)
  })

  it('resolves an owner that hydrates after the tab first rendered on its next reveal', async () => {
    readContext.mockImplementation(() => {
      throw new Error('owner not hydrated')
    })
    const { result, rerender } = renderMarker(folderFile('/late-owner'))
    expect(readStatus).not.toHaveBeenCalled()

    readContext.mockReturnValue({ target: { kind: 'local' } })
    readStatus.mockResolvedValueOnce({ path: '/late-owner/.git', exists: false, reason: 'missing' })
    rerender({ visible: false })
    rerender({ visible: true })
    await act(async () => {})

    expect(readStatus).toHaveBeenCalledWith({ scope: 'path', path: '/late-owner/.git' }, null)
    expect(result.current).toBe(false)
  })

  it('renders once per tab switch and does not re-stat a missing marker for same-root tabs', async () => {
    readStatus.mockResolvedValue({ path: '/switch/.git', exists: false, reason: 'missing' })
    const tabs = ['a', 'b', 'c', 'd'].map((name) =>
      folderFile('/switch', {
        id: `/switch/src/${name}.ts`,
        filePath: `/switch/src/${name}.ts`,
        relativePath: `src/${name}.ts`
      })
    )
    let renders = 0
    const { result, rerender } = renderHook(
      ({ file }) => {
        renders += 1
        return useFolderGitMarkerPresent(file, true)
      },
      { initialProps: { file: tabs[0] } }
    )
    await act(async () => {})
    expect(result.current).toBe(false)
    const rendersBeforeSwitches = renders

    for (const file of [...tabs.slice(1), tabs[0]]) {
      rerender({ file })
    }
    await act(async () => {})

    expect(renders - rendersBeforeSwitches).toBe(tabs.length)
    expect(readStatus).toHaveBeenCalledTimes(1)
    expect(result.current).toBe(false)
  })

  it('keys the marker by owner, so another host has its own result', async () => {
    readStatus.mockResolvedValueOnce({ path: '/shared/.git', exists: false, reason: 'missing' })
    renderMarker(folderFile('/shared'))
    await act(async () => {})

    readContext.mockReturnValue({ target: { kind: 'environment', environmentId: 'env-1' } })
    const remote = folderFile('/shared', { id: 'remote-tab', runtimeEnvironmentId: 'env-1' })
    readStatus.mockResolvedValueOnce({ path: '/shared/.git', exists: true })
    const { result } = renderMarker(remote)
    await act(async () => {})

    expect(readStatus).toHaveBeenLastCalledWith({ scope: 'path', path: '/shared/.git' }, 'env-1')
    expect(result.current).toBe(true)
    expect(fileHasGitBaseline(useAppStore.getState(), remote)).toBe(true)
  })

  it('does not probe SSH-owned or unresolved owners the diff loader would route elsewhere', () => {
    readContext.mockReturnValue({ target: { kind: 'local' }, expectedSshTargetId: 'box' })
    const sshFile = folderFile('/ssh')
    expect(renderMarker(sshFile).result.current).toBeUndefined()
    expect(fileHasGitBaseline(useAppStore.getState(), sshFile)).toBe(true)

    readContext.mockImplementation(() => {
      throw new Error('owner changed')
    })
    expect(renderMarker(folderFile('/unresolved')).result.current).toBeUndefined()
    expect(readStatus).not.toHaveBeenCalled()
  })
})
