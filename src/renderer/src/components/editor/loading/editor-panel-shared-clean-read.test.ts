// @vitest-environment happy-dom
import { StrictMode, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { useAppStore } from '@/store/index'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
import {
  ORCA_EDITOR_FILE_CACHE_STALE_EVENT,
  ORCA_EDITOR_FILE_SAVED_EVENT,
  notifyEditorExternalFileChange
} from '../autosave/editor-autosave'
import { stampCleanTabDiskBaseline } from '../external-changes/editor-clean-tab-disk-baseline'
import { syncEditorPanelContentCache } from './editor-panel-content-cache'
import type { FileContent } from './editor-panel-content-types'
import { useEditorPanelContentState } from './useEditorPanelContentState'

const readRuntimeFileContent = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/files/reads/runtime-file-read-client', async (original) => ({
  ...(await original()),
  readRuntimeFileContent
}))

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const root = '/repo'
const worktreeId = 'R::repo'
const filePath = `${root}/notes.md`
const fileId = `${worktreeId}::${filePath}`
const otherPath = `${root}/other.md`
const otherId = `${worktreeId}::${otherPath}`

function makeOpenFile(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: fileId,
    filePath,
    relativePath: 'notes.md',
    worktreeId,
    mode: 'edit',
    language: 'markdown',
    isDirty: false,
    ...overrides
  }
}

function mountPanel(initialProps: { activeId: string | null; visible: boolean }) {
  return renderHook(
    ({ activeId, visible }: { activeId: string | null; visible: boolean }) => {
      const openFiles = useAppStore((s) => s.openFiles)
      const activeFile = activeId ? (openFiles.find((f) => f.id === activeId) ?? null) : null
      return useEditorPanelContentState({
        activeFile,
        isVisible: visible,
        openFiles,
        isChangesMode: false,
        gitStatusEntries: undefined,
        editorViewMode: {}
      })
    },
    { initialProps }
  )
}

describe('shared clean file reads across editor groups', () => {
  let initialState: ReturnType<typeof useAppStore.getState>

  beforeEach(() => {
    initialState = useAppStore.getState()
    readRuntimeFileContent.mockReset()
    syncEditorPanelContentCache({}, {}, [])
    useAppStore.setState({
      activeWorktreeId: worktreeId,
      activeWorkspaceExecutionHostId: 'local',
      repos: [
        {
          id: 'R',
          path: root,
          displayName: 'repo',
          badgeColor: '#000',
          addedAt: 0,
          executionHostId: 'local',
          connectionId: null
        }
      ],
      worktreesByRepo: {
        R: [makeWorktree({ id: worktreeId, repoId: 'R', path: root, hostId: 'local' })]
      },
      openFiles: [
        makeOpenFile(),
        makeOpenFile({ id: otherId, filePath: otherPath, relativePath: 'other.md' })
      ],
      editorDrafts: {}
    })
  })

  afterEach(() => {
    cleanup()
    syncEditorPanelContentCache({}, {}, [])
    useAppStore.setState(initialState, true)
  })

  it('updates hidden same-ID peers without watch delivery, reveals without extra read, and leaves unrelated caches empty', async () => {
    readRuntimeFileContent.mockResolvedValueOnce({ content: 'v1', isBinary: false })
    const a = mountPanel({ activeId: fileId, visible: true })
    const unrelated = mountPanel({ activeId: null, visible: false })
    await waitFor(() => expect(a.result.current.fileContents[fileId]?.content).toBe('v1'))
    expect(useAppStore.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('v1')
    )

    a.rerender({ activeId: fileId, visible: false })
    readRuntimeFileContent.mockResolvedValueOnce({ content: 'v2', isBinary: false })
    const b = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(b.result.current.fileContents[fileId]?.content).toBe('v2'))
    expect(useAppStore.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('v2')
    )
    expect(a.result.current.fileContents[fileId]).toEqual({ content: 'v2', isBinary: false })
    expect(a.result.current.fileContents[fileId]?.isStale).toBeUndefined()
    expect(unrelated.result.current.fileContents[fileId]).toBeUndefined()

    b.unmount()
    const readsBeforeReveal = readRuntimeFileContent.mock.calls.length
    a.rerender({ activeId: fileId, visible: true })
    await act(async () => {
      await Promise.resolve()
    })
    expect(a.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(readRuntimeFileContent).toHaveBeenCalledTimes(readsBeforeReveal)
  })

  it('orders overlapping reads when older finishes first, preserving newer outstanding read', async () => {
    const older = deferred<FileContent>()
    const newer = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)

    const a = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(1))
    const b = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(2))

    await act(async () => {
      older.resolve({ content: 'v1', isBinary: false })
      await older.promise
    })
    expect(a.result.current.fileContents[fileId]?.content).toBe('v1')
    expect(b.result.current.fileContents[fileId]?.content).toBeUndefined()

    await act(async () => {
      newer.resolve({ content: 'v2', isBinary: false })
      await newer.promise
    })
    expect(b.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(a.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(useAppStore.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('v2')
    )
  })

  it('rejects late older read even when newer read saw unchanged bytes, and retires generations on unmount', async () => {
    useAppStore.getState().setLastKnownDiskSignature(fileId, getDiskBaselineSignature('v2'))
    const older = deferred<FileContent>()
    const newer = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)

    const a = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(1))
    const b = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(2))

    await act(async () => {
      newer.resolve({ content: 'v2', isBinary: false })
      await newer.promise
    })
    expect(a.result.current.fileContents[fileId]?.content).toBe('v2')

    await act(async () => {
      older.resolve({ content: 'v1', isBinary: false })
      await older.promise
    })
    expect(a.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(b.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(useAppStore.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('v2')
    )

    const unmountedRead = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(unmountedRead.promise)
    const c = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(3))
    c.unmount()
    await act(async () => {
      unmountedRead.resolve({ content: 'stale-after-unmount', isBinary: false })
      await unmountedRead.promise
    })
    expect(b.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(useAppStore.getState().openFiles[0].lastKnownDiskSignature).toBe(
      getDiskBaselineSignature('v2')
    )

    // Owner change retires an in-flight generation for the same ID.
    const reownedRead = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(reownedRead.promise)
    const d = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(4))
    act(() => {
      useAppStore.setState((s) => ({
        openFiles: s.openFiles.map((f) =>
          f.id === fileId ? { ...f, filePath: `${root}/renamed.md`, relativePath: 'renamed.md' } : f
        )
      }))
    })
    await act(async () => {
      reownedRead.resolve({ content: 'old-owner', isBinary: false })
      await reownedRead.promise
    })
    expect(d.result.current.fileContents[fileId]?.content).not.toBe('old-owner')
    d.unmount()
  })

  it('handles StrictMode mount, visible-first external changes, liveTail exclusion, and save fencing', async () => {
    // StrictMode keeps one initial read with wakeWslDistro: true.
    const strictRead = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(strictRead.promise)
    const strictPanel = renderHook(
      () => {
        const openFiles = useAppStore((s) => s.openFiles)
        return useEditorPanelContentState({
          activeFile: openFiles[0] ?? null,
          isVisible: true,
          openFiles,
          isChangesMode: false,
          gitStatusEntries: undefined,
          editorViewMode: {}
        })
      },
      { wrapper: ({ children }) => createElement(StrictMode, null, children) }
    )
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(1))
    expect(readRuntimeFileContent.mock.calls[0]?.[0]).toMatchObject({ wakeWslDistro: true })
    await act(async () => {
      strictRead.resolve({ content: 'v1', isBinary: false })
      await strictRead.promise
    })
    expect(strictPanel.result.current.fileContents[fileId]?.content).toBe('v1')

    // Visible group mounted BEFORE hidden peer still updates hidden peer on external change.
    const hiddenPeer = mountPanel({ activeId: fileId, visible: false })
    expect(hiddenPeer.result.current.fileContents[fileId]?.content).toBe('v1')
    readRuntimeFileContent.mockResolvedValueOnce({ content: 'v2', isBinary: false })
    act(() => {
      notifyEditorExternalFileChange({
        worktreeId,
        worktreePath: root,
        relativePath: 'notes.md'
      })
    })
    await waitFor(() => expect(strictPanel.result.current.fileContents[fileId]?.content).toBe('v2'))
    expect(hiddenPeer.result.current.fileContents[fileId]?.content).toBe('v2')
    expect(hiddenPeer.result.current.fileContents[fileId]?.isStale).toBeUndefined()

    // Pre-save peer read is fenced by ORCA_EDITOR_FILE_SAVED_EVENT so stale text cannot overwrite saved content.
    const preSaveRead = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(preSaveRead.promise)
    const slowPeer = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(3))
    act(() => {
      window.dispatchEvent(
        new CustomEvent(ORCA_EDITOR_FILE_SAVED_EVENT, {
          detail: { fileId, content: 'v3-saved', recordViewIds: [fileId] }
        })
      )
    })
    await act(async () => {
      preSaveRead.resolve({ content: 'v2-pre-save', isBinary: false })
      await preSaveRead.promise
    })
    expect(strictPanel.result.current.fileContents[fileId]?.content).toBe('v3-saved')
    expect(slowPeer.result.current.fileContents[fileId]?.content).toBe('v3-saved')

    strictPanel.unmount()
    hiddenPeer.unmount()
    slowPeer.unmount()

    // Live-tail log tabs do not broadcast clean-read snapshots across groups.
    const tailId = `${worktreeId}::${root}/app.log`
    useAppStore.setState((s) => ({
      openFiles: [
        ...s.openFiles,
        makeOpenFile({
          id: tailId,
          filePath: `${root}/app.log`,
          relativePath: 'app.log',
          readOnly: true,
          liveTail: true
        })
      ]
    }))
    const cleanReads: unknown[] = []
    const onEvent = (event: Event): void => {
      if (event instanceof CustomEvent && event.detail?.kind === 'clean-read') {
        cleanReads.push(event.detail)
      }
    }
    window.addEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, onEvent)
    try {
      stampCleanTabDiskBaseline(tailId, { content: 'line1\n', isBinary: false }, undefined, 500)
      expect(cleanReads).toHaveLength(0)
    } finally {
      window.removeEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, onEvent)
    }
  })

  it('preserves dirty draft and conflict baseline when a tab turns dirty during a peer read', async () => {
    readRuntimeFileContent.mockResolvedValueOnce({ content: 'v1', isBinary: false })
    const a = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(a.result.current.fileContents[fileId]?.content).toBe('v1'))

    const peerRead = deferred<FileContent>()
    readRuntimeFileContent.mockReturnValueOnce(peerRead.promise)
    const b = mountPanel({ activeId: fileId, visible: true })
    await waitFor(() => expect(readRuntimeFileContent).toHaveBeenCalledTimes(2))

    act(() => {
      useAppStore.getState().markFileDirty(fileId, true)
      useAppStore.getState().setEditorDraft(fileId, 'unsaved draft')
    })
    await act(async () => {
      peerRead.resolve({ content: 'v2', isBinary: false })
      await peerRead.promise
    })

    const file = useAppStore.getState().openFiles.find((f) => f.id === fileId)
    expect(file?.isDirty).toBe(true)
    expect(file?.lastKnownDiskSignature).toBe(getDiskBaselineSignature('v1'))
    expect(file?.externalMutation).toBe('changed')
    expect(useAppStore.getState().editorDrafts[fileId]).toBe('unsaved draft')
    expect(a.result.current.fileContents[fileId]?.content).toBe('v1')
    b.unmount()
  })

  it('keeps different-ID sibling stale notifications, Markdown whitespace drafts, and skips non-clean publications', async () => {
    const siblingWorktreeId = 'R::repo-2'
    const siblingId = `${siblingWorktreeId}::${filePath}`
    const disk = '# Title\r\n\nbody\r\n'
    const draft = '# Title\r\n\r\nbody\r\n  '
    useAppStore.setState({
      worktreesByRepo: {
        R: [
          makeWorktree({ id: worktreeId, repoId: 'R', path: root, hostId: 'local' }),
          makeWorktree({ id: siblingWorktreeId, repoId: 'R', path: root, hostId: 'local' })
        ]
      },
      openFiles: []
    })
    useAppStore.setState({
      openFiles: [
        makeOpenFile({ lastKnownDiskSignature: getDiskBaselineSignature('older') }),
        makeOpenFile({
          id: siblingId,
          worktreeId: siblingWorktreeId,
          lastKnownDiskSignature: getDiskBaselineSignature('older')
        })
      ],
      editorDrafts: {}
    })

    const events: CustomEvent['detail'][] = []
    const listener = (event: Event): void => {
      if (event instanceof CustomEvent) {
        events.push(event.detail)
      }
    }
    window.addEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, listener)
    try {
      readRuntimeFileContent.mockResolvedValueOnce({
        content: disk,
        isBinary: false,
        terminalArtifactGrantId: 'grant-1'
      })
      const a = mountPanel({ activeId: fileId, visible: true })
      await waitFor(() => expect(a.result.current.fileContents[fileId]?.content).toBe(disk))
      expect(events).toContainEqual({ fileId: siblingId, savedContent: undefined })
      expect(
        events.filter((e) => e?.kind === 'clean-read' && e?.fileId === siblingId)
      ).toHaveLength(0)
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: 'clean-read',
          fileId,
          content: expect.objectContaining({ content: disk, terminalArtifactGrantId: 'grant-1' })
        })
      )

      act(() => {
        useAppStore.getState().setEditorDraft(fileId, draft)
      })
      readRuntimeFileContent.mockResolvedValueOnce({ content: disk, isBinary: false })
      const b = mountPanel({ activeId: fileId, visible: true })
      await waitFor(() => expect(b.result.current.fileContents[fileId]?.content).toBe(disk))
      expect(useAppStore.getState().editorDrafts[fileId]).toBe(draft)

      events.length = 0
      stampCleanTabDiskBaseline(fileId, { content: 'decoded-diff', isBinary: false })
      stampCleanTabDiskBaseline(fileId, { content: '', isBinary: true }, undefined, 99)
      stampCleanTabDiskBaseline(
        fileId,
        { content: '', isBinary: false, loadError: 'EACCES' },
        undefined,
        100
      )
      expect(events.filter((e) => e?.kind === 'clean-read')).toHaveLength(0)
    } finally {
      window.removeEventListener(ORCA_EDITOR_FILE_CACHE_STALE_EVENT, listener)
    }
  })
})
