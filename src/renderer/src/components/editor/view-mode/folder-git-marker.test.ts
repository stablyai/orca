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

    readStatus.mockResolvedValueOnce({ path: '/linked/.git', exists: false, reason: 'unavailable' })
    await act(async () => useAppStore.setState({ folderWorkspacePathStatuses: {} }))
    rerender({ visible: false })
    rerender({ visible: true })

    expect(result.current).toBe(true)
  })

  it('rechecks a missing marker on focus and keeps it when the recheck is inconclusive', async () => {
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

    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(result.current).toBe(false)
  })

  it('discards a delayed missing result across Git initialization and removal', async () => {
    const path = '/changed/.git'
    const stale = Promise.withResolvers<FolderWorkspacePathStatus>()
    readStatus
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce({ path, exists: true })
      .mockResolvedValueOnce({ path, exists: false, reason: 'missing' })
    const { result } = renderMarker(folderFile('/changed'))
    await act(async () => useAppStore.setState({ folderWorkspacePathStatuses: {} }))
    expect(result.current).toBe(true)
    await act(async () => stale.resolve({ path, exists: false, reason: 'missing' }))
    expect(result.current).toBe(true)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    expect(result.current).toBe(false)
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
