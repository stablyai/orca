import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginFrameIsolationStore } from '@/store/plugins/frames/plugin-frame-isolation'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import { findWorkspaceFileRoute } from '@/lib/files/access/runtime-workspace-file-route'
import type * as RuntimeEnvironmentRevisionModule from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type * as RuntimeTerminalArtifactGrantModule from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import {
  hostOpensGrantedFilesInPlace,
  hostStreamsGrantedFiles
} from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { grantRestoredHostFile } from './restored-host-file-grant'
import { placeAbsoluteTab } from './absolute-tab-placement'

vi.mock('@/lib/files/access/runtime-workspace-file-route', () => ({
  findWorkspaceFileRoute: vi.fn()
}))

vi.mock(
  '@/runtime/rpc/environment-revisions/runtime-environment-revision',
  async (importOriginal) => {
    const actual = await importOriginal<typeof RuntimeEnvironmentRevisionModule>()
    return {
      ...actual,
      captureRuntimeEnvironmentRequestRevision: vi.fn(() => 7)
    }
  }
)

vi.mock('@/runtime/files/grants/runtime-terminal-artifact-grant', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeTerminalArtifactGrantModule>()
  return {
    ...actual,
    hostOpensGrantedFilesInPlace: vi.fn(async () => true),
    hostStreamsGrantedFiles: vi.fn(async () => true)
  }
})

vi.mock('./restored-host-file-grant', () => ({
  grantRestoredHostFile: vi.fn()
}))

const STATE = useAppStore.getState()
const READ_TARGET = { kind: 'environment' as const, environmentId: 'env-linux' }

function siblingRoute(filePath: string, relativePath: string) {
  return {
    worktreeId: 'wt-repo-b',
    relativePath,
    executionHostId: 'runtime:env-linux' as const,
    filePath
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  usePluginPanelsStore.setState({ plugins: [], fetchStatus: 'ready' })
  usePluginFrameIsolationStore.setState({ isolated: null, learnedUnder: undefined })
  vi.mocked(hostOpensGrantedFilesInPlace).mockResolvedValue(true)
  vi.mocked(hostStreamsGrantedFiles).mockResolvedValue(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  usePluginPanelsStore.setState({ plugins: [], fetchStatus: 'idle' })
  usePluginFrameIsolationStore.setState({ isolated: null, learnedUnder: undefined })
})

function makePngBytesPlugin(): PluginHostListEntry {
  return {
    pluginKey: 'pixel-editor',
    consentFingerprint: null,
    name: 'Pixel Editor',
    version: '1.0.0',
    publisher: 'test',
    status: 'running',
    needsReconsent: false,
    isDev: false,
    official: false,
    bundled: false,
    capabilities: [],
    panels: [],
    commands: [],
    hasWorker: false,
    restarts: 0,
    customEditors: [
      {
        id: 'png-editor',
        title: 'Pixel Editor',
        extensions: ['.png'],
        filenames: [],
        contentKind: 'bytes',
        priority: 'default',
        frame: 'isolated'
      }
    ]
  }
}

describe('placeAbsoluteTab for cross-workspace read-only preview tabs', () => {
  it('keeps a restored media, image, or PDF tab in place as a read-only grant when the host streams granted files', async () => {
    for (const file of [
      { path: '/srv/repo-b/audio.wav', rel: 'audio.wav', bytes: 39_000_000 },
      { path: '/srv/repo-b/photo.png', rel: 'photo.png', bytes: 3_000_000 },
      { path: '/srv/repo-b/doc.pdf', rel: 'doc.pdf', bytes: 8_000_000 }
    ]) {
      vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(siblingRoute(file.path, file.rel))
      vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
        grantId: 'grant-restored',
        readOnly: false,
        byteLength: file.bytes,
        binary: true
      })

      const placement = await placeAbsoluteTab({
        state: STATE,
        worktreeId: 'folder:fw-chat',
        tab: { worktreeId: 'folder:fw-chat', filePath: file.path },
        executionHostId: 'runtime:env-linux',
        readTarget: READ_TARGET,
        runtimeEnvironmentId: 'env-linux'
      })

      expect(placement).toEqual({
        kind: 'grant',
        grantId: 'grant-restored',
        readOnly: true,
        byteLength: file.bytes,
        binary: true,
        pairing: 7
      })
    }
  })

  it('still moves non-preview binaries and large editable files to the holding workspace', async () => {
    for (const file of [
      { path: '/srv/repo-b/archive.zip', rel: 'archive.zip', bytes: 50_000, binary: true as const },
      { path: '/srv/repo-b/huge.ts', rel: 'huge.ts', bytes: 500_000, binary: undefined },
      { path: '/srv/repo-b/diagram.svg', rel: 'diagram.svg', bytes: 400_000, binary: undefined }
    ]) {
      const route = siblingRoute(file.path, file.rel)
      vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(route)
      vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
        grantId: 'grant-restored',
        readOnly: false,
        byteLength: file.bytes,
        ...(file.binary ? { binary: true as const } : {})
      })

      const placement = await placeAbsoluteTab({
        state: STATE,
        worktreeId: 'folder:fw-chat',
        tab: { worktreeId: 'folder:fw-chat', filePath: file.path },
        executionHostId: 'runtime:env-linux',
        readTarget: READ_TARGET,
        runtimeEnvironmentId: 'env-linux'
      })

      expect(placement).toEqual({ kind: 'move', route })
    }
  })

  it('moves restored preview binaries to the holding workspace when the host cannot stream granted files', async () => {
    vi.mocked(hostStreamsGrantedFiles).mockResolvedValue(false)
    const route = siblingRoute('/srv/repo-b/audio.wav', 'audio.wav')
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(route)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-restored',
      readOnly: false,
      byteLength: 39_000_000,
      binary: true
    })

    const placement = await placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: { worktreeId: 'folder:fw-chat', filePath: '/srv/repo-b/audio.wav' },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })

    expect(placement).toEqual({ kind: 'move', route })
  })

  it('moves a restored preview tab to the holding workspace when an enabled bytes custom editor matches it', async () => {
    const plugin: PluginHostListEntry = {
      pluginKey: 'pixel-editor',
      consentFingerprint: null,
      name: 'Pixel Editor',
      version: '1.0.0',
      publisher: 'test',
      status: 'running',
      needsReconsent: false,
      isDev: false,
      official: false,
      bundled: false,
      capabilities: [],
      panels: [],
      commands: [],
      hasWorker: false,
      restarts: 0,
      customEditors: [
        {
          id: 'png-editor',
          title: 'Pixel Editor',
          extensions: ['.png'],
          filenames: [],
          contentKind: 'bytes',
          priority: 'default',
          frame: 'isolated'
        }
      ]
    }
    usePluginPanelsStore.setState({ plugins: [plugin], fetchStatus: 'ready' })
    const route = siblingRoute('/srv/repo-b/photo.png', 'photo.png')
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(route)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-restored',
      readOnly: false,
      byteLength: 3_000_000,
      binary: true
    })

    const placement = await placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: { worktreeId: 'folder:fw-chat', filePath: '/srv/repo-b/photo.png' },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })

    expect(placement).toEqual({ kind: 'move', route })
  })

  it('waits for a loading plugin catalog before restoring a preview tab in place', async () => {
    let resolveList: ((plugins: PluginHostListEntry[]) => void) | undefined
    const list = vi.fn(
      () =>
        new Promise<PluginHostListEntry[]>((resolve) => {
          resolveList = resolve
        })
    )
    vi.stubGlobal('window', { api: { plugins: { list } } })
    usePluginPanelsStore.setState({ plugins: [], fetchStatus: 'idle' })
    const fetchPending = usePluginPanelsStore.getState().fetchPlugins()
    expect(usePluginPanelsStore.getState().fetchStatus).toBe('loading')
    const route = siblingRoute('/srv/repo-b/photo.png', 'photo.png')
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(route)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-restored',
      readOnly: false,
      byteLength: 3_000_000,
      binary: true
    })

    let settled = false
    const pending = placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: { worktreeId: 'folder:fw-chat', filePath: '/srv/repo-b/photo.png' },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    }).then((value) => {
      settled = true
      return value
    })
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
    expect(settled).toBe(false)
    resolveList?.([makePngBytesPlugin()])
    await fetchPending

    expect(await pending).toEqual({ kind: 'move', route })
  })

  it('keeps an isolated bytes custom editor file in place as a read-only preview when effective frame isolation is disabled', async () => {
    usePluginPanelsStore.setState({ plugins: [makePngBytesPlugin()], fetchStatus: 'ready' })
    usePluginFrameIsolationStore.setState({ isolated: null, learnedUnder: undefined })
    const isFrameIsolationEnabled = vi.fn(async () => false)
    vi.stubGlobal('window', { api: { plugins: { isFrameIsolationEnabled } } })
    const route = siblingRoute('/srv/repo-b/photo.png', 'photo.png')
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(route)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-restored',
      readOnly: false,
      byteLength: 3_000_000,
      binary: true
    })

    const placement = await placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: { worktreeId: 'folder:fw-chat', filePath: '/srv/repo-b/photo.png' },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })

    expect(isFrameIsolationEnabled).toHaveBeenCalledTimes(1)
    expect(placement).toEqual({
      kind: 'grant',
      grantId: 'grant-restored',
      readOnly: true,
      byteLength: 3_000_000,
      binary: true,
      pairing: 7
    })
  })

  it('requests clearing preview readOnly when moving a previously read-only preview tab to a writable holding workspace, while preserving genuine readOnly tabs', async () => {
    usePluginPanelsStore.setState({ plugins: [makePngBytesPlugin()], fetchStatus: 'ready' })
    const pngRoute = siblingRoute('/srv/repo-b/photo.png', 'photo.png')
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(pngRoute)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-restored',
      readOnly: false,
      byteLength: 3_000_000,
      binary: true
    })

    const movedPreview = await placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: { worktreeId: 'folder:fw-chat', filePath: '/srv/repo-b/photo.png', readOnly: true },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })
    expect(movedPreview).toEqual({ kind: 'move', route: pngRoute, clearReadOnly: true })

    // Live grant in-session also migrates cleanly once a writable bytes plugin is enabled.
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(pngRoute)
    const movedLivePreview = await placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: {
        worktreeId: 'folder:fw-chat',
        filePath: '/srv/repo-b/photo.png',
        terminalArtifactGrantId: 'grant-live',
        readOnly: true
      },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })
    expect(movedLivePreview).toEqual({ kind: 'move', route: pngRoute, clearReadOnly: true })

    // Non-preview or View Log read-only tabs keep their readOnly flag when moved.
    const logRoute = siblingRoute('/srv/repo-b/app.log', 'app.log')
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(logRoute)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-large-log',
      readOnly: false,
      byteLength: 5_000_000
    })

    const movedLog = await placeAbsoluteTab({
      state: STATE,
      worktreeId: 'folder:fw-chat',
      tab: {
        worktreeId: 'folder:fw-chat',
        filePath: '/srv/repo-b/app.log',
        readOnly: true,
        liveTail: true
      },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })
    expect(movedLog).toEqual({ kind: 'move', route: logRoute })
  })

  it('keeps a read-only preview tab in place instead of colliding when the holding workspace already has the same file open', async () => {
    usePluginPanelsStore.setState({ plugins: [makePngBytesPlugin()], fetchStatus: 'ready' })
    const pngRoute = siblingRoute('/srv/repo-b/photo.png', 'photo.png')
    const stateWithHolderTab = {
      ...STATE,
      openFiles: [
        {
          id: 'wt-repo-b::runtime:env-linux::/srv/repo-b/photo.png',
          filePath: '/srv/repo-b/photo.png',
          relativePath: 'photo.png',
          worktreeId: 'wt-repo-b',
          runtimeEnvironmentId: 'env-linux',
          language: 'plaintext',
          isDirty: false,
          mode: 'edit' as const
        }
      ]
    }

    // In-session reload with a live read-only preview grant keeps reading in place instead of colliding.
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(pngRoute)
    const liveReload = await placeAbsoluteTab({
      state: stateWithHolderTab,
      worktreeId: 'folder:fw-chat',
      tab: {
        worktreeId: 'folder:fw-chat',
        filePath: '/srv/repo-b/photo.png',
        terminalArtifactGrantId: 'grant-live',
        readOnly: true
      },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })
    expect(liveReload).toEqual({ kind: 'read' })

    // Restored read-only preview tab also stays in place via read-only grant when holder tab already exists.
    vi.mocked(findWorkspaceFileRoute).mockReturnValueOnce(pngRoute)
    vi.mocked(grantRestoredHostFile).mockResolvedValueOnce({
      grantId: 'grant-restored',
      readOnly: false,
      byteLength: 3_000_000,
      binary: true
    })
    const restoredReload = await placeAbsoluteTab({
      state: stateWithHolderTab,
      worktreeId: 'folder:fw-chat',
      tab: {
        worktreeId: 'folder:fw-chat',
        filePath: '/srv/repo-b/photo.png',
        readOnly: true
      },
      executionHostId: 'runtime:env-linux',
      readTarget: READ_TARGET,
      runtimeEnvironmentId: 'env-linux'
    })
    expect(restoredReload).toEqual({
      kind: 'grant',
      grantId: 'grant-restored',
      readOnly: true,
      byteLength: 3_000_000,
      binary: true,
      pairing: 7
    })
  })
})
