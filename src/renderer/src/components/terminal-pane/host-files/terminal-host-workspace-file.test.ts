import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { callHostRoute } from '@/runtime/rpc/calls/host-route-call'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { usePluginPanelsStore } from '@/store/plugins/catalog/plugin-contribution-catalog'
import { usePluginFrameIsolationStore } from '@/store/plugins/frames/plugin-frame-isolation'
import { useAppStore } from '@/store'
import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import {
  TERMINAL_PATH_ABSOLUTE_FILES_RUNTIME_CAPABILITY,
  TERMINAL_PATH_IN_PLACE_FILES_RUNTIME_CAPABILITY,
  type RuntimeTerminalPathResolution
} from '../../../../../shared/terminal/runtime-terminal-file-path'
import { TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY } from '../../../../../shared/file-access/files-runtime-capabilities'
import { resolveHostWorkspaceFile } from './terminal-host-workspace-file'

vi.mock('@/runtime/rpc/calls/host-route-call', () => ({
  callHostRoute: vi.fn()
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: vi.fn()
}))

const CONTEXT = {
  target: { kind: 'environment' as const, environmentId: 'env-linux' },
  worktreeId: 'folder:fw-chat',
  worktreePath: '/srv/bots/chat'
}

function holderResolution(
  absolutePath: string,
  relativePath: string
): RuntimeTerminalPathResolution {
  return {
    worktree: 'wt-repo-b',
    relativePath,
    absolutePath,
    exists: true,
    isDirectory: false,
    openTarget: {
      kind: 'worktree-file',
      provider: 'local',
      relativePath,
      absolutePath
    }
  }
}

function grantResolution(
  absolutePath: string,
  opts: { byteLength: number; binary?: true; grantId?: string }
): RuntimeTerminalPathResolution {
  return {
    worktree: 'folder:fw-chat',
    relativePath: null,
    absolutePath,
    exists: true,
    isDirectory: false,
    openTarget: {
      kind: 'absolute-file',
      provider: 'local',
      absolutePath,
      grantId: opts.grantId ?? 'grant-1',
      byteLength: opts.byteLength,
      ...(opts.binary ? { binary: true as const } : {})
    }
  }
}

function mockCapabilities(supported: readonly string[]): void {
  vi.mocked(runtimeEnvironmentSupportsCapability).mockImplementation(async (_envId, cap) =>
    supported.includes(cap)
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  usePluginPanelsStore.setState({ plugins: [], fetchStatus: 'ready' })
  usePluginFrameIsolationStore.setState({ isolated: null, learnedUnder: undefined })
  mockCapabilities([
    TERMINAL_PATH_IN_PLACE_FILES_RUNTIME_CAPABILITY,
    TERMINAL_PATH_ABSOLUTE_FILES_RUNTIME_CAPABILITY,
    TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY
  ])
})

afterEach(() => {
  vi.unstubAllGlobals()
  usePluginPanelsStore.setState({ plugins: [], fetchStatus: 'idle' })
  usePluginFrameIsolationStore.setState({ isolated: null, learnedUnder: undefined })
})

function makeBytesEditorPlugin(overrides: Partial<PluginHostListEntry> = {}): PluginHostListEntry {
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
    ],
    ...overrides
  }
}

describe('resolveHostWorkspaceFile cross-workspace in-place preview grants', () => {
  it.each([
    { label: 'large audio', path: '/srv/repo-b/audio.wav', rel: 'audio.wav', bytes: 39_000_000 },
    { label: 'video', path: '/srv/repo-b/clip.mp4', rel: 'clip.mp4', bytes: 12_000_000 },
    { label: 'raster image', path: '/srv/repo-b/shot.png', rel: 'shot.png', bytes: 2_500_000 },
    { label: 'PDF document', path: '/srv/repo-b/spec.pdf', rel: 'spec.pdf', bytes: 5_000_000 }
  ])(
    'opens another workspace $label in place through a read-only grant when the host streams granted files',
    async ({ path, rel, bytes }) => {
      vi.mocked(callHostRoute)
        .mockResolvedValueOnce(holderResolution(path, rel))
        .mockResolvedValueOnce(grantResolution(path, { byteLength: bytes, binary: true }))

      const result = await resolveHostWorkspaceFile(CONTEXT, path)

      expect(result).toEqual({
        kind: 'grant',
        absolutePath: path,
        grantId: 'grant-1',
        isDirectory: false,
        readOnly: true
      })
    }
  )

  it('keeps non-preview binaries, large text files, and large SVGs on the holding workspace', async () => {
    for (const entry of [
      { path: '/srv/repo-b/archive.zip', rel: 'archive.zip', bytes: 40_000, binary: true as const },
      { path: '/srv/repo-b/large.ts', rel: 'large.ts', bytes: 600_000, binary: undefined },
      { path: '/srv/repo-b/diagram.svg', rel: 'diagram.svg', bytes: 400_000, binary: undefined }
    ]) {
      vi.mocked(callHostRoute)
        .mockResolvedValueOnce(holderResolution(entry.path, entry.rel))
        .mockResolvedValueOnce(
          grantResolution(entry.path, { byteLength: entry.bytes, binary: entry.binary })
        )

      const result = await resolveHostWorkspaceFile(CONTEXT, entry.path)

      expect(result).toEqual({
        kind: 'host',
        absolutePath: entry.path,
        worktreeId: 'wt-repo-b',
        worktreePath: '/srv/repo-b',
        executionHostId: 'runtime:env-linux',
        isDirectory: false
      })
    }
  })

  it('classifies symlinked preview names by the host canonical target path', async () => {
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/shot.png', 'shot.png'))
      .mockResolvedValueOnce(grantResolution('/srv/repo-b/drawing.svg', { byteLength: 400_000 }))

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/shot.png')

    expect(result).toEqual({
      kind: 'host',
      absolutePath: '/srv/repo-b/shot.png',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:env-linux',
      isDirectory: false
    })
  })

  it('falls back to the holding workspace for preview binaries when the host cannot stream granted files', async () => {
    mockCapabilities([
      TERMINAL_PATH_IN_PLACE_FILES_RUNTIME_CAPABILITY,
      TERMINAL_PATH_ABSOLUTE_FILES_RUNTIME_CAPABILITY
    ])
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/audio.wav', 'audio.wav'))
      .mockResolvedValueOnce(
        grantResolution('/srv/repo-b/audio.wav', { byteLength: 39_000_000, binary: true })
      )

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/audio.wav')

    expect(result).toEqual({
      kind: 'host',
      absolutePath: '/srv/repo-b/audio.wav',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:env-linux',
      isDirectory: false
    })
  })

  it('keeps small editable text files editable in place without checking chunk streaming', async () => {
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/README.md', 'README.md'))
      .mockResolvedValueOnce(grantResolution('/srv/repo-b/README.md', { byteLength: 4_800 }))

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/README.md')

    expect(result).toEqual({
      kind: 'grant',
      absolutePath: '/srv/repo-b/README.md',
      grantId: 'grant-1',
      isDirectory: false,
      readOnly: false
    })
    expect(runtimeEnvironmentSupportsCapability).not.toHaveBeenCalledWith(
      'env-linux',
      TERMINAL_ARTIFACT_CHUNK_RUNTIME_CAPABILITY,
      expect.anything()
    )
  })

  it('keeps explicit editor opens on the holding workspace instead of downgrading to a read-only preview grant', async () => {
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/shot.png', 'shot.png'))
      .mockResolvedValueOnce(
        grantResolution('/srv/repo-b/shot.png', { byteLength: 2_500_000, binary: true })
      )

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/shot.png', {
      explicitDestination: 'editor'
    })

    expect(result).toEqual({
      kind: 'host',
      absolutePath: '/srv/repo-b/shot.png',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:env-linux',
      isDirectory: false
    })
  })

  it('keeps preview files on the holding workspace when an enabled bytes custom editor matches them', async () => {
    usePluginPanelsStore.setState({ plugins: [makeBytesEditorPlugin()], fetchStatus: 'ready' })
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/shot.png', 'shot.png'))
      .mockResolvedValueOnce(
        grantResolution('/srv/repo-b/shot.png', { byteLength: 2_500_000, binary: true })
      )

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/shot.png')

    expect(result).toEqual({
      kind: 'host',
      absolutePath: '/srv/repo-b/shot.png',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:env-linux',
      isDirectory: false
    })
  })

  it('ignores disabled bytes custom editor plugins and still opens read-only preview files in place', async () => {
    usePluginPanelsStore.setState({
      plugins: [makeBytesEditorPlugin({ status: 'disabled' })],
      fetchStatus: 'ready'
    })
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/shot.png', 'shot.png'))
      .mockResolvedValueOnce(
        grantResolution('/srv/repo-b/shot.png', { byteLength: 2_500_000, binary: true })
      )

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/shot.png')

    expect(result).toEqual({
      kind: 'grant',
      absolutePath: '/srv/repo-b/shot.png',
      grantId: 'grant-1',
      isDirectory: false,
      readOnly: true
    })
  })

  it('waits for a loading plugin catalog before deciding whether a bytes custom editor claims a preview file', async () => {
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
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/shot.png', 'shot.png'))
      .mockResolvedValueOnce(
        grantResolution('/srv/repo-b/shot.png', { byteLength: 2_500_000, binary: true })
      )

    let settled = false
    const pending = resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/shot.png').then((value) => {
      settled = true
      return value
    })
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
    expect(settled).toBe(false)
    resolveList?.([makeBytesEditorPlugin()])
    await fetchPending

    const result = await pending
    expect(result).toEqual({
      kind: 'host',
      absolutePath: '/srv/repo-b/shot.png',
      worktreeId: 'wt-repo-b',
      worktreePath: '/srv/repo-b',
      executionHostId: 'runtime:env-linux',
      isDirectory: false
    })
  })

  it('opens an isolated bytes custom editor file as an in-place read-only preview when effective frame isolation is disabled', async () => {
    usePluginPanelsStore.setState({ plugins: [makeBytesEditorPlugin()], fetchStatus: 'ready' })
    usePluginFrameIsolationStore.setState({ isolated: null, learnedUnder: undefined })
    const isFrameIsolationEnabled = vi.fn(async () => false)
    vi.stubGlobal('window', { api: { plugins: { isFrameIsolationEnabled } } })
    vi.mocked(callHostRoute)
      .mockResolvedValueOnce(holderResolution('/srv/repo-b/shot.png', 'shot.png'))
      .mockResolvedValueOnce(
        grantResolution('/srv/repo-b/shot.png', { byteLength: 2_500_000, binary: true })
      )

    const result = await resolveHostWorkspaceFile(CONTEXT, '/srv/repo-b/shot.png')

    expect(isFrameIsolationEnabled).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      kind: 'grant',
      absolutePath: '/srv/repo-b/shot.png',
      grantId: 'grant-1',
      isDirectory: false,
      readOnly: true
    })
    expect(useAppStore.getState()).toBeDefined()
  })
})
