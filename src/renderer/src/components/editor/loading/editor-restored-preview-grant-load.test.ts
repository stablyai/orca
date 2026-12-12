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
          id: 'wt-repo-b',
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
})

afterEach(() => {
  useAppStore.setState({
    repos: initialState.repos,
    worktreesByRepo: initialState.worktreesByRepo,
    folderWorkspaces: initialState.folderWorkspaces,
    openFiles: initialState.openFiles,
    editorDrafts: initialState.editorDrafts
  })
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
})
