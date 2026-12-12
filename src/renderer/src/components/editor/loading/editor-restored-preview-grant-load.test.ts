// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { FileContent } from './editor-panel-content-types'
import { useEditorPanelFileContentLoader } from './useEditorPanelFileContentLoader'
import { readEditorCsvFileContent } from '../csv/preview/csv-file-content'
import { placeAbsoluteTab } from '../file-ownership/absolute-tab-placement'

vi.mock('../csv/preview/csv-file-content', () => ({
  keepShownCsvPreview: (_previous: FileContent | undefined, loaded: FileContent) => loaded,
  readEditorCsvFileContent: vi.fn()
}))

vi.mock('../file-ownership/absolute-tab-placement', () => ({
  placeAbsoluteTab: vi.fn()
}))

const initialState = useAppStore.getState()

function makeRestoredTab(overrides: Partial<OpenFile> = {}): OpenFile {
  return {
    id: 'folder:fw-chat::runtime:env-linux::/srv/repo-b/audio.wav',
    filePath: '/srv/repo-b/audio.wav',
    relativePath: '/srv/repo-b/audio.wav',
    worktreeId: 'folder:fw-chat',
    runtimeEnvironmentId: 'env-linux',
    language: 'plaintext',
    isDirty: false,
    mode: 'edit',
    ...overrides
  }
}

function seedRemoteWorkspace(tab: OpenFile, draft?: string): void {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.setState({
    repos: [
      {
        id: 'repo-b',
        path: '/srv/repo-b',
        displayName: 'repo-b',
        badgeColor: '#000',
        addedAt: 0,
        executionHostId: 'runtime:env-linux'
      }
    ],
    worktreesByRepo: {
      'repo-b': [
        makeWorktree({
          id: 'repo-b::/srv/repo-b',
          repoId: 'repo-b',
          path: '/srv/repo-b',
          hostId: 'runtime:env-linux',
          runtimeOwnerEnvironmentId: 'env-linux'
        })
      ]
    },
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'fw-chat',
        name: 'Chat Workspace',
        folderPath: '/srv/bots/chat',
        executionHostId: 'runtime:env-linux'
      })
    ],
    openFiles: [tab],
    editorDrafts: draft === undefined ? {} : { [tab.id]: draft }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(placeAbsoluteTab).mockReset()
  vi.mocked(readEditorCsvFileContent).mockReset()
})

afterEach(() => {
  useAppStore.setState(initialState, true)
})

describe('useEditorPanelFileContentLoader restored read-only preview grant convergence', () => {
  it('converges a clean restored tab to readOnly while keeping the read-only grant off the tab and loading its preview', async () => {
    const tab = makeRestoredTab()
    seedRemoteWorkspace(tab)
    vi.mocked(placeAbsoluteTab).mockResolvedValueOnce({
      kind: 'grant',
      grantId: 'grant-restored-audio',
      readOnly: true,
      pairing: 7
    })
    vi.mocked(readEditorCsvFileContent).mockResolvedValueOnce({
      content: '',
      isBinary: true,
      mimeType: 'audio/wav',
      mediaUrl: 'orca-media://file/tok-1',
      terminalArtifactGrantId: 'grant-restored-audio',
      readOnly: true
    })

    let contents: Record<string, FileContent> = {}
    const { result } = renderHook(() =>
      useEditorPanelFileContentLoader({
        fileLoadRetryAttemptsRef: { current: {} },
        fileReadGenerationCounterRef: { current: 0 },
        fileReadGenerationRef: { current: {} },
        openFilesRef: { current: [tab] },
        outstandingFileReadsRef: { current: {} },
        setFileContents: (update) => {
          contents = typeof update === 'function' ? update(contents) : update
        }
      })
    )

    await result.current(tab.filePath, tab.id, tab.worktreeId, tab.relativePath, { force: true })

    expect(readEditorCsvFileContent).toHaveBeenCalledWith(
      expect.objectContaining({
        filePath: '/srv/repo-b/audio.wav',
        worktreeId: 'folder:fw-chat',
        terminalArtifactGrantId: 'grant-restored-audio',
        expectedEnvironmentPairingRevision: 7,
        pageOversizedBinary: true
      }),
      true
    )
    const updated = useAppStore.getState().openFiles.find((f) => f.id === tab.id)
    expect(updated?.worktreeId).toBe('folder:fw-chat')
    expect(updated?.readOnly).toBe(true)
    expect(updated?.terminalArtifactGrantId).toBeUndefined()
    expect(contents[tab.id]).toEqual(
      expect.objectContaining({
        isBinary: true,
        mimeType: 'audio/wav',
        mediaUrl: 'orca-media://file/tok-1',
        readOnly: true
      })
    )
  })

  it('keeps a restored tab with an unsaved draft writable in store while marking the loaded read-only grant content readOnly', async () => {
    const tab = makeRestoredTab({
      id: 'folder:fw-chat::runtime:env-linux::/srv/repo-b/notes.txt',
      filePath: '/srv/repo-b/notes.txt',
      relativePath: '/srv/repo-b/notes.txt',
      isDirty: true
    })
    seedRemoteWorkspace(tab, 'local unsaved draft')
    vi.mocked(placeAbsoluteTab).mockResolvedValueOnce({
      kind: 'grant',
      grantId: 'grant-ro-text',
      readOnly: true,
      pairing: 7
    })
    vi.mocked(readEditorCsvFileContent).mockResolvedValueOnce({
      content: 'disk text',
      isBinary: false,
      terminalArtifactGrantId: 'grant-ro-text'
    })

    let contents: Record<string, FileContent> = {}
    const { result } = renderHook(() =>
      useEditorPanelFileContentLoader({
        fileLoadRetryAttemptsRef: { current: {} },
        fileReadGenerationCounterRef: { current: 0 },
        fileReadGenerationRef: { current: {} },
        openFilesRef: { current: [tab] },
        outstandingFileReadsRef: { current: {} },
        setFileContents: (update) => {
          contents = typeof update === 'function' ? update(contents) : update
        }
      })
    )

    await result.current(tab.filePath, tab.id, tab.worktreeId, tab.relativePath, { force: true })

    const updated = useAppStore.getState().openFiles.find((f) => f.id === tab.id)
    expect(updated?.readOnly).toBeUndefined()
    expect(updated?.isDirty).toBe(true)
    expect(useAppStore.getState().editorDrafts[tab.id]).toBe('local unsaved draft')
    expect(contents[tab.id]?.readOnly).toBe(true)
  })

  it('stamps verified runtimeEnvironmentId on a legacy paired tab so subsequent refreshes stay remote instead of falling back to local access', async () => {
    const legacyTab = makeRestoredTab({
      id: '/srv/repo-b/audio.wav',
      runtimeEnvironmentId: undefined
    })
    seedRemoteWorkspace(legacyTab)
    vi.mocked(placeAbsoluteTab)
      .mockResolvedValueOnce({
        kind: 'grant',
        grantId: 'grant-first',
        readOnly: true,
        pairing: 7
      })
      .mockResolvedValueOnce({
        kind: 'grant',
        grantId: 'grant-second',
        readOnly: true,
        pairing: 7
      })
    vi.mocked(readEditorCsvFileContent)
      .mockResolvedValueOnce({
        content: '',
        isBinary: true,
        mimeType: 'audio/wav',
        mediaUrl: 'orca-media://file/tok-1',
        terminalArtifactGrantId: 'grant-first',
        readOnly: true
      })
      .mockResolvedValueOnce({
        content: '',
        isBinary: true,
        mimeType: 'audio/wav',
        mediaUrl: 'orca-media://file/tok-2',
        terminalArtifactGrantId: 'grant-second',
        readOnly: true
      })

    let contents: Record<string, FileContent> = {}
    const { result } = renderHook(() =>
      useEditorPanelFileContentLoader({
        fileLoadRetryAttemptsRef: { current: {} },
        fileReadGenerationCounterRef: { current: 0 },
        fileReadGenerationRef: { current: {} },
        openFilesRef: { current: [legacyTab] },
        outstandingFileReadsRef: { current: {} },
        setFileContents: (update) => {
          contents = typeof update === 'function' ? update(contents) : update
        }
      })
    )

    await result.current(
      legacyTab.filePath,
      legacyTab.id,
      legacyTab.worktreeId,
      legacyTab.relativePath,
      { force: true }
    )

    const afterFirst = useAppStore.getState().openFiles.find((f) => f.id === legacyTab.id)
    expect(afterFirst?.readOnly).toBe(true)
    expect(afterFirst?.runtimeEnvironmentId).toBe('env-linux')
    expect(contents[legacyTab.id]?.mediaUrl).toBe('orca-media://file/tok-1')

    await result.current(
      legacyTab.filePath,
      legacyTab.id,
      legacyTab.worktreeId,
      legacyTab.relativePath,
      { force: true }
    )

    expect(placeAbsoluteTab).toHaveBeenCalledTimes(2)
    expect(readEditorCsvFileContent).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        target: { kind: 'environment', environmentId: 'env-linux' },
        access: undefined,
        terminalArtifactGrantId: 'grant-second'
      }),
      true
    )
    expect(contents[legacyTab.id]?.mediaUrl).toBe('orca-media://file/tok-2')
  })

  it('clears preview readOnly when migrating a restored preview tab back to its holding workspace, while preserving genuine readOnly tabs', async () => {
    const previewTab = makeRestoredTab({
      id: 'folder:fw-chat::runtime:env-linux::/srv/repo-b/photo.png',
      filePath: '/srv/repo-b/photo.png',
      relativePath: '/srv/repo-b/photo.png',
      terminalArtifactGrantId: 'grant-old-ro',
      readOnly: true
    })
    seedRemoteWorkspace(previewTab)
    vi.mocked(placeAbsoluteTab).mockResolvedValueOnce({
      kind: 'move',
      route: {
        worktreeId: 'repo-b::/srv/repo-b',
        relativePath: 'photo.png',
        executionHostId: 'runtime:env-linux'
      },
      clearReadOnly: true
    })

    let contents: Record<string, FileContent> = {}
    const { result } = renderHook(() =>
      useEditorPanelFileContentLoader({
        fileLoadRetryAttemptsRef: { current: {} },
        fileReadGenerationCounterRef: { current: 0 },
        fileReadGenerationRef: { current: {} },
        openFilesRef: { current: [previewTab] },
        outstandingFileReadsRef: { current: {} },
        setFileContents: (update) => {
          contents = typeof update === 'function' ? update(contents) : update
        }
      })
    )

    await result.current(
      previewTab.filePath,
      previewTab.id,
      previewTab.worktreeId,
      previewTab.relativePath,
      { force: true }
    )

    const migratedPreview = useAppStore
      .getState()
      .openFiles.find((f) => f.filePath === '/srv/repo-b/photo.png')
    expect(migratedPreview?.worktreeId).toBe('repo-b::/srv/repo-b')
    expect(migratedPreview?.relativePath).toBe('photo.png')
    expect(migratedPreview?.readOnly).toBeUndefined()
    expect(migratedPreview?.terminalArtifactGrantId).toBeUndefined()

    // A non-preview read-only tab moving without clearReadOnly retains readOnly: true.
    const logTab = makeRestoredTab({
      id: 'folder:fw-chat::runtime:env-linux::/srv/repo-b/app.log',
      filePath: '/srv/repo-b/app.log',
      relativePath: '/srv/repo-b/app.log',
      readOnly: true,
      liveTail: true
    })
    seedRemoteWorkspace(logTab)
    vi.mocked(placeAbsoluteTab).mockResolvedValueOnce({
      kind: 'move',
      route: {
        worktreeId: 'repo-b::/srv/repo-b',
        relativePath: 'app.log',
        executionHostId: 'runtime:env-linux'
      }
    })

    await result.current(logTab.filePath, logTab.id, logTab.worktreeId, logTab.relativePath, {
      force: true
    })

    const migratedLog = useAppStore
      .getState()
      .openFiles.find((f) => f.filePath === '/srv/repo-b/app.log')
    expect(migratedLog?.worktreeId).toBe('repo-b::/srv/repo-b')
    expect(migratedLog?.readOnly).toBe(true)
    expect(migratedLog?.liveTail).toBe(true)
    expect(contents).toEqual({})
  })
})
