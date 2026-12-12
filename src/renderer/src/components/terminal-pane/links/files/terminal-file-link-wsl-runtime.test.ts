// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { PublicKnownRuntimeEnvironment } from '../../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { IBuffer, IBufferLine, ILink, Terminal } from '@xterm/xterm'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { RuntimeTerminalPathResolution } from '../../../../../../shared/terminal/runtime-terminal-file-path'
import { buildFileLinkActions } from './terminal-file-link-actions'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { createFilePathLinkProvider } from './terminal-link-handlers'
import { getTerminalFileContext } from '../../host-files/terminal-file-path-mapping'
import {
  getTerminalPathExistsCacheKey,
  startTerminalPathExistsProbe
} from './terminal-path-exists-cache'

const mocks = vi.hoisted(() => ({
  openInFileManager: vi.fn(),
  openFilePath: vi.fn(),
  callHostRoute: vi.fn(),
  downloadAndOpenRemoteTerminalFile: vi.fn(),
  downloadRemoteTerminalFile: vi.fn(),
  downloadRemoteTerminalFolder: vi.fn(),
  statUserOpenedPath: vi.fn(),
  supportsCapability: vi.fn(),
  openTerminalHtmlFileInBrowser: vi.fn(() => true),
  openLinkedFileInEditor: vi.fn(() => 'tab-1')
}))

vi.mock('@/runtime/rpc/calls/host-route-call', () => ({
  callHostRoute: mocks.callHostRoute
}))

vi.mock('./terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: mocks.downloadAndOpenRemoteTerminalFile,
  downloadRemoteTerminalFile: mocks.downloadRemoteTerminalFile,
  downloadRemoteTerminalFolder: mocks.downloadRemoteTerminalFolder
}))

vi.mock('@/lib/files/access/user-opened-local-path', () => ({
  statUserOpenedPath: mocks.statUserOpenedPath
}))

vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: mocks.supportsCapability
}))

vi.mock('./terminal-file-link-browser-open', () => ({
  openTerminalHtmlFileInBrowser: mocks.openTerminalHtmlFileInBrowser
}))

vi.mock('./terminal-file-link-editor-open', () => ({
  isExplicitEditorScopeKept: () => true,
  openLinkedFileInEditor: mocks.openLinkedFileInEditor
}))

const WINDOWS_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/135.0.0.0 Electron/35.0.0'
const LINUX_USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/135.0.0.0 Electron/35.0.0'

const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(window.navigator, 'userAgent')

function setUserAgent(userAgent: string): void {
  Object.defineProperty(window.navigator, 'userAgent', {
    value: userAgent,
    configurable: true
  })
}

function setWebClientFlag(value: boolean | undefined): void {
  if (value === undefined) {
    Reflect.deleteProperty(window, '__ORCA_WEB_CLIENT__')
  } else {
    Reflect.set(window, '__ORCA_WEB_CLIENT__', value)
  }
}

function makeWslEnvironment(distro = 'Ubuntu', id = 'wsl:ubuntu'): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: `${distro} (WSL)`,
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      {
        id: `ws-${id}`,
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: 'ws://127.0.0.1:4100'
      }
    ],
    preferredEndpointId: `ws-${id}`,
    orcadDeployment: { kind: 'wsl', distro, localPort: 4100, remotePort: 4100 }
  }
}

function makeRemoteEnvironment(id = 'remote-1'): PublicKnownRuntimeEnvironment {
  return {
    id,
    name: 'Remote Linux',
    createdAt: 1,
    updatedAt: 1,
    pairingRevision: 1,
    lastUsedAt: null,
    runtimeId: null,
    endpoints: [
      {
        id: `ws-${id}`,
        kind: 'websocket',
        label: 'WebSocket',
        endpoint: 'ws://127.0.0.1:4200'
      }
    ],
    preferredEndpointId: `ws-${id}`
  }
}

function seedWslWorkspace(
  options: {
    environments?: PublicKnownRuntimeEnvironment[]
    executionHostId?: 'local' | `ssh:${string}` | `runtime:${string}`
    connectionId?: string | null
    runtimeOwnerEnvironmentId?: string
  } = {}
): void {
  const base = useAppStore.getInitialState()
  useAppStore.setState(base, true)
  const environments = options.environments ?? [makeWslEnvironment()]
  const executionHostId = options.executionHostId ?? 'runtime:wsl%3Aubuntu'
  const runtimeOwnerEnvironmentId = options.runtimeOwnerEnvironmentId ?? 'wsl:ubuntu'
  useAppStore.setState({
    settings: {
      ...base.settings!,
      experimentalWslHosts: true,
      activeRuntimeEnvironmentId: null
    },
    runtimeEnvironments: environments,
    repos: [
      {
        id: 'repo-1',
        displayName: 'proj',
        badgeColor: '#3b82f6',
        addedAt: 1,
        path: '/home/user/proj',
        connectionId: options.connectionId ?? null,
        executionHostId
      }
    ],
    worktreesByRepo: {
      'repo-1': [
        {
          id: 'wt-1',
          repoId: 'repo-1',
          displayName: 'main',
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 1,
          head: '0000000',
          branch: 'main',
          isBare: false,
          path: '/home/user/proj',
          isMainWorktree: true,
          hostId: executionHostId,
          ...(runtimeOwnerEnvironmentId ? { runtimeOwnerEnvironmentId } : {})
        }
      ]
    }
  })
}

function installShellApiStubs(): void {
  const currentApi: Partial<typeof window.api> | undefined = window.api
  const currentShell: Partial<typeof window.api.shell> | undefined = currentApi?.shell
  Object.defineProperty(window, 'api', {
    value: {
      ...currentApi,
      shell: {
        ...currentShell,
        openInFileManager: mocks.openInFileManager,
        openFilePath: mocks.openFilePath
      }
    },
    configurable: true,
    writable: true
  })
}

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  vi.clearAllMocks()
  setUserAgent(WINDOWS_USER_AGENT)
  setWebClientFlag(undefined)
  seedWslWorkspace()
  installShellApiStubs()
  mocks.openInFileManager.mockResolvedValue({ ok: true })
  mocks.openFilePath.mockResolvedValue(true)
  mocks.downloadAndOpenRemoteTerminalFile.mockResolvedValue(true)
  mocks.statUserOpenedPath.mockResolvedValue({ isDirectory: false, escapesWorktree: false })
  mocks.supportsCapability.mockResolvedValue(false)
})

afterEach(() => {
  setWebClientFlag(undefined)
  if (originalUserAgentDescriptor) {
    Object.defineProperty(window.navigator, 'userAgent', originalUserAgentDescriptor)
  }
})

describe('terminal file links for WSL runtime on Windows (#55219)', () => {
  it('offers Reveal in File Explorer and direct Open with default app without Download for /tmp and workspace files', async () => {
    const htmlActions = buildFileLinkActions(
      '/tmp/claude-1000/scratchpad/report.html',
      null,
      null,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        runtimeEnvironmentId: 'wsl:ubuntu'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu' }
    )

    expect(htmlActions.destination).toBe('/tmp/claude-1000/scratchpad/report.html')
    expect(htmlActions.primary?.label).toBe('Orca Browser')
    expect(htmlActions.alternate?.label).toBe('Open with default app')
    const secondaryLabels = (htmlActions.secondaryActions ?? []).map((row) => row.label)
    expect(secondaryLabels).toContain('Reveal in File Explorer')
    expect(secondaryLabels).not.toContain('Download…')

    const revealRow = htmlActions.secondaryActions?.find(
      (row) => row.label === 'Reveal in File Explorer'
    )
    await revealRow?.run()
    expect(mocks.openInFileManager).toHaveBeenCalledWith(
      '/tmp/claude-1000/scratchpad/report.html',
      'runtime:wsl%3Aubuntu'
    )

    const mdActions = buildFileLinkActions(
      '/home/user/proj/README.md',
      10,
      2,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        runtimeEnvironmentId: 'wsl:ubuntu'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu' }
    )
    expect(mdActions.alternate?.label).toBe('Open with default app')
    expect(mdActions.secondaryActions?.map((row) => row.label)).toContain('Reveal in File Explorer')
    expect(mdActions.secondaryActions?.map((row) => row.label)).not.toContain('Download…')
  })

  it('opens WSL workspace files and granted /tmp HTML files directly via shell.openFilePath without downloading', async () => {
    mocks.statUserOpenedPath.mockResolvedValueOnce({ isDirectory: false, escapesWorktree: false })

    openDetectedFilePath('/home/user/proj/README.md', 7, 3, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      runtimeEnvironmentId: 'wsl:ubuntu',
      openWithSystemDefault: true
    })
    await flushAsyncWork()

    expect(mocks.openFilePath).toHaveBeenCalledWith(
      '/home/user/proj/README.md',
      'runtime:wsl%3Aubuntu',
      { line: 7, column: 3 }
    )
    expect(mocks.downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()

    vi.clearAllMocks()
    const crossWorkspaceResolution: RuntimeTerminalPathResolution = {
      worktree: 'wt-other',
      relativePath: 'notes.md',
      absolutePath: '/home/user/other-proj/notes.md',
      exists: true,
      isDirectory: false
    }
    mocks.callHostRoute.mockResolvedValueOnce(crossWorkspaceResolution)

    openDetectedFilePath('/home/user/other-proj/notes.md', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      runtimeEnvironmentId: 'wsl:ubuntu',
      openWithSystemDefault: true
    })
    await flushAsyncWork()

    expect(mocks.openFilePath).toHaveBeenCalledWith(
      '/home/user/other-proj/notes.md',
      'runtime:wsl%3Aubuntu',
      undefined
    )
    expect(mocks.downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()

    vi.clearAllMocks()
    const grantResolution: RuntimeTerminalPathResolution = {
      worktree: 'wt-1',
      relativePath: null,
      absolutePath: '/tmp/claude-1000/scratchpad/report.html',
      exists: true,
      isDirectory: false,
      openTarget: {
        kind: 'absolute-file',
        provider: 'local',
        absolutePath: '/tmp/claude-1000/scratchpad/report.html',
        grantId: 'grant-1'
      }
    }
    mocks.callHostRoute.mockResolvedValueOnce(grantResolution)

    openDetectedFilePath('/tmp/claude-1000/scratchpad/report.html', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      runtimeEnvironmentId: 'wsl:ubuntu',
      openWithSystemDefault: true
    })
    await flushAsyncWork()

    expect(mocks.openFilePath).toHaveBeenCalledWith(
      '/tmp/claude-1000/scratchpad/report.html',
      'runtime:wsl%3Aubuntu',
      undefined
    )
    expect(mocks.downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()
  })

  it('opens WSL runtime directories directly via shell.openFilePath with the WSL owner host', async () => {
    mocks.statUserOpenedPath.mockResolvedValueOnce({ isDirectory: true, escapesWorktree: false })

    openDetectedFilePath('/home/user/proj/docs', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      runtimeEnvironmentId: 'wsl:ubuntu',
      openWithSystemDefault: true
    })
    await flushAsyncWork()

    expect(mocks.openFilePath).toHaveBeenCalledWith('/home/user/proj/docs', 'runtime:wsl%3Aubuntu')
  })

  it('reports failure and does not fall back to Orca when shell.openFilePath returns false or rejects', async () => {
    const onOpenFailure = vi.fn()
    mocks.statUserOpenedPath.mockResolvedValueOnce({ isDirectory: false, escapesWorktree: false })
    mocks.openFilePath.mockResolvedValueOnce(false)

    openDetectedFilePath('/home/user/proj/report.html', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      runtimeEnvironmentId: 'wsl:ubuntu',
      openWithSystemDefault: true,
      onOpenFailure
    })
    await flushAsyncWork()

    expect(onOpenFailure).toHaveBeenCalledWith({ verdict: 'unavailable', error: undefined })
    expect(mocks.openTerminalHtmlFileInBrowser).not.toHaveBeenCalled()
    expect(mocks.openLinkedFileInEditor).not.toHaveBeenCalled()

    // Local non-HTML default-app open rejection also reports once and does not fall back to editor.
    vi.clearAllMocks()
    seedWslWorkspace({
      environments: [],
      executionHostId: 'local',
      runtimeOwnerEnvironmentId: ''
    })
    const openError = new Error('launch failed')
    mocks.statUserOpenedPath.mockResolvedValueOnce({ isDirectory: false, escapesWorktree: false })
    mocks.openFilePath.mockRejectedValueOnce(openError)

    openDetectedFilePath('/home/user/proj/README.md', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      openWithSystemDefault: true,
      onOpenFailure
    })
    await flushAsyncWork()

    expect(onOpenFailure).toHaveBeenCalledWith({ verdict: 'unavailable', error: openError })
    expect(mocks.openLinkedFileInEditor).not.toHaveBeenCalled()

    // Stale request: a superseding openDetectedFilePath call suppresses the earlier failure report.
    vi.clearAllMocks()
    let resolvePendingOpen!: (opened: boolean) => void
    mocks.statUserOpenedPath
      .mockResolvedValueOnce({ isDirectory: false, escapesWorktree: false })
      .mockResolvedValueOnce({ isDirectory: false, escapesWorktree: false })
    mocks.openFilePath.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolvePendingOpen = resolve
        })
    )
    mocks.openFilePath.mockResolvedValueOnce(true)

    const staleFailure = vi.fn()
    openDetectedFilePath('/home/user/proj/README.md', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      openWithSystemDefault: true,
      onOpenFailure: staleFailure
    })
    await flushAsyncWork()

    openDetectedFilePath('/home/user/proj/OTHER.md', null, null, {
      worktreeId: 'wt-1',
      worktreePath: '/home/user/proj',
      openWithSystemDefault: true
    })
    resolvePendingOpen(false)
    await flushAsyncWork()

    expect(staleFailure).not.toHaveBeenCalled()
  })

  it('keeps remote download and omits Reveal for non-WSL servers, SSH, web clients, and non-Windows platforms', () => {
    // 1. Non-WSL paired remote server
    seedWslWorkspace({
      environments: [makeRemoteEnvironment('remote-1')],
      executionHostId: 'runtime:remote-1',
      runtimeOwnerEnvironmentId: 'remote-1'
    })
    const remoteActions = buildFileLinkActions(
      '/tmp/report.html',
      null,
      null,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        runtimeEnvironmentId: 'remote-1'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'remote-1' }
    )
    expect(remoteActions.alternate?.label).toBe('Download & open with default app')
    expect(remoteActions.secondaryActions?.map((r) => r.label) ?? []).not.toContain(
      'Reveal in File Explorer'
    )

    // 2. SSH workspace
    seedWslWorkspace({
      environments: [makeWslEnvironment()],
      executionHostId: 'ssh:prod',
      connectionId: 'prod',
      runtimeOwnerEnvironmentId: ''
    })
    const sshActions = buildFileLinkActions(
      '/tmp/report.html',
      null,
      null,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        runtimeEnvironmentId: null
      },
      { kind: 'ssh', connectionId: 'prod' }
    )
    expect(sshActions.alternate?.label).toBe('Download & open with default app')
    expect(sshActions.secondaryActions?.map((r) => r.label) ?? []).not.toContain(
      'Reveal in File Explorer'
    )

    // 3. Paired web client on Windows UA
    seedWslWorkspace()
    setWebClientFlag(true)
    const webActions = buildFileLinkActions(
      '/tmp/report.html',
      null,
      null,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        runtimeEnvironmentId: 'wsl:ubuntu'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu' }
    )
    expect(webActions.alternate?.label).toBe('Download & open with default app')
    expect(webActions.secondaryActions?.map((r) => r.label) ?? []).not.toContain(
      'Reveal in File Explorer'
    )

    // 4. Non-Windows desktop
    setWebClientFlag(undefined)
    setUserAgent(LINUX_USER_AGENT)
    const linuxActions = buildFileLinkActions(
      '/tmp/report.html',
      null,
      null,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        runtimeEnvironmentId: 'wsl:ubuntu'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'wsl:ubuntu' }
    )
    expect(linuxActions.alternate?.label).toBe('Download & open with default app')
    expect(linuxActions.secondaryActions?.map((r) => r.label) ?? []).not.toContain(
      'Open Containing Folder'
    )
  })

  it('shows the Shift+Ctrl+click default-app hover hint for WSL runtime on Windows and Orca-only hint for non-WSL remote server', async () => {
    const makeLine = (text: string): IBufferLine => ({
      length: text.length,
      isWrapped: false,
      translateToString: () => text,
      getCell: () => undefined
    })
    const createTerminal = (lineText: string): Terminal => {
      const line = makeLine(lineText)
      const buffer: Pick<IBuffer, 'length' | 'getLine'> = {
        length: 1,
        getLine: (y: number) => (y === 0 ? line : undefined)
      }
      const terminalStub = {
        buffer: { active: buffer },
        clearSelection: vi.fn()
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal xterm Terminal stub for link hover test
      return terminalStub as unknown as Terminal
    }

    const wslFileContext = getTerminalFileContext('wt-1', '/home/user/proj', 'wsl:ubuntu')
    const cacheKey = getTerminalPathExistsCacheKey({
      absolutePath: '/home/user/proj/README.md',
      connectionId: wslFileContext.connectionId,
      isRemoteRuntimePath: true,
      runtimeEnvironmentId: 'wsl:ubuntu'
    })
    const pathExistsCache = new Map([
      [cacheKey, { exists: true, ...startTerminalPathExistsProbe() }]
    ])
    const tooltip = document.createElement('div')
    const terminal = createTerminal('/home/user/proj/README.md')
    const managerStub = {
      getPanes: () => [{ id: 1, terminal }]
    }
    const managerRef = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal PaneManager stub for link hover test
      current: managerStub as unknown as PaneManager
    }
    const provider = createFilePathLinkProvider(
      1,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        startupCwd: '/home/user/proj',
        runtimeEnvironmentId: 'wsl:ubuntu',
        managerRef,
        linkProviderDisposablesRef: { current: new Map() },
        pathExistsCache
      },
      tooltip,
      'Click for actions, Ctrl+click to open, or Shift+Ctrl+click for default app'
    )

    const links = await new Promise<ILink[] | undefined>((resolve) => {
      provider.provideLinks(1, resolve)
    })
    expect(links?.length).toBe(1)
    links![0].hover?.(new MouseEvent('mouseover'), links![0].text)
    expect(tooltip.textContent).toContain('Shift+Ctrl+click for default app')

    // Non-WSL remote server stays Orca-only
    seedWslWorkspace({
      environments: [makeRemoteEnvironment('remote-1')],
      executionHostId: 'runtime:remote-1',
      runtimeOwnerEnvironmentId: 'remote-1'
    })
    const remoteFileContext = getTerminalFileContext('wt-1', '/home/user/proj', 'remote-1')
    const remoteCacheKey = getTerminalPathExistsCacheKey({
      absolutePath: '/home/user/proj/README.md',
      connectionId: remoteFileContext.connectionId,
      isRemoteRuntimePath: true,
      runtimeEnvironmentId: 'remote-1'
    })
    const remoteCache = new Map([
      [remoteCacheKey, { exists: true, ...startTerminalPathExistsProbe() }]
    ])
    const remoteProvider = createFilePathLinkProvider(
      1,
      {
        worktreeId: 'wt-1',
        worktreePath: '/home/user/proj',
        startupCwd: '/home/user/proj',
        runtimeEnvironmentId: 'remote-1',
        managerRef,
        linkProviderDisposablesRef: { current: new Map() },
        pathExistsCache: remoteCache
      },
      tooltip,
      'Click for actions, Ctrl+click to open, or Shift+Ctrl+click for default app'
    )
    const remoteLinks = await new Promise<ILink[] | undefined>((resolve) => {
      remoteProvider.provideLinks(1, resolve)
    })
    expect(remoteLinks?.length).toBe(1)
    remoteLinks![0].hover?.(new MouseEvent('mouseover'), remoteLinks![0].text)
    expect(tooltip.textContent).toContain('Ctrl+click to open in Orca')
  })
})
