import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { RemotePathMapping } from '#shared/file-access/remote-path-mapping'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import type { ShellOpenRemoteMappedLocalResult } from '#shared/shell/opening/shell-open-types'
import { findPathFromTerminalCwd } from '@/lib/files/open/terminal-host-workspace-file'
import { openDetectedFilePath } from './terminal-file-open-routing'
import { buildFileLinkActions } from './terminal-file-link-actions'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() }
}))
vi.mock('@/lib/files/open/terminal-host-workspace-file', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return { ...actual, findPathFromTerminalCwd: vi.fn(async () => null) }
})
vi.mock('./terminal-file-open-routing', () => ({
  openDetectedFilePath: vi.fn()
}))

const openRemoteMappedLocalPath = vi.fn<() => Promise<ShellOpenRemoteMappedLocalResult>>()
const initialState = useAppStore.getState()

function setRemotePathMappings(remotePathMappings: RemotePathMapping[]): void {
  useAppStore.setState({
    settings: createGlobalSettingsFixture({ remotePathMappings })
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { api: { shell: { openRemoteMappedLocalPath } } })
  vi.stubGlobal('navigator', { userAgent: 'Macintosh' })
  useAppStore.setState({
    ...initialState,
    folderWorkspaces: [
      makeFolderWorkspace({
        id: 'fw-win',
        name: 'Win Project',
        folderPath: 'C:\\dev\\project',
        executionHostId: 'runtime:win-box'
      })
    ]
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(initialState)
})

describe('buildFileLinkActions with remote path mappings', () => {
  it('adds Open on this computer and reveal to secondary actions when openLocallyByDefault is false', async () => {
    openRemoteMappedLocalPath.mockResolvedValue({
      status: 'opened',
      localPath: '/Users/me/My Drive/report.docx'
    })
    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: false
      }
    ])

    const actions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    expect(actions.primary.label).toBe('Open file')
    const openLocal = actions.secondaryActions?.find(
      (action) => action.label === 'Open on this computer'
    )
    expect(openLocal).toBeDefined()
    expect(openLocal?.external).toBe(true)

    await openLocal?.run()
    expect(openRemoteMappedLocalPath).toHaveBeenCalledWith({
      hostId: 'runtime:win-box',
      remotePath: 'G:\\My Drive\\report.docx',
      mode: 'open'
    })
  })

  it('promotes Open on this computer to primary and retains Open file when openLocallyByDefault is true', () => {
    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: true
      }
    ])

    const actions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    expect(actions.primary.label).toBe('Open on this computer')
    expect(actions.secondaryActions?.some((action) => action.label === 'Open file')).toBe(true)
  })

  it('does not add local open actions when the mapping belongs to a different remote host', () => {
    setRemotePathMappings([
      {
        id: 'other',
        hostId: 'runtime:other-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: true
      }
    ])

    const actions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    expect(actions.primary.label).toBe('Open file')
    expect(
      actions.secondaryActions?.some((action) => action.label === 'Open on this computer') ?? false
    ).toBe(false)
  })

  it('resolves live terminal cwd before opening or revealing relative paired terminal links from popover actions', async () => {
    vi.mocked(findPathFromTerminalCwd)
      .mockResolvedValueOnce('G:\\My Drive\\sub\\report.docx')
      .mockResolvedValueOnce('G:\\My Drive\\sub\\report.docx')
    openRemoteMappedLocalPath
      .mockResolvedValueOnce({ status: 'opened', localPath: '/Users/me/My Drive/sub/report.docx' })
      .mockResolvedValueOnce({
        status: 'revealed',
        localPath: '/Users/me/My Drive/sub/report.docx'
      })

    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: false
      }
    ])

    const actions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box',
        terminalHandle: 'term-1',
        relativeLinkPath: 'report.docx',
        relativeLinkCwd: 'G:\\My Drive'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    const openLocal = actions.secondaryActions?.find(
      (action) => action.label === 'Open on this computer'
    )
    const revealLocal = actions.secondaryActions?.find(
      (action) => action.label === 'Reveal in Finder'
    )
    expect(openLocal).toBeDefined()
    expect(revealLocal).toBeDefined()

    await openLocal?.run()
    expect(openRemoteMappedLocalPath).toHaveBeenLastCalledWith({
      hostId: 'runtime:win-box',
      remotePath: 'G:\\My Drive\\sub\\report.docx',
      mode: 'open'
    })

    await revealLocal?.run()
    expect(openRemoteMappedLocalPath).toHaveBeenLastCalledWith({
      hostId: 'runtime:win-box',
      remotePath: 'G:\\My Drive\\sub\\report.docx',
      mode: 'reveal'
    })
  })

  it('passes skipRemotePathMapping on Download & open with default app when openLocallyByDefault is true', () => {
    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: true
      }
    ])

    const actions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    expect(actions.alternate?.label).toBe('Download & open with default app')
    void actions.alternate?.run()
    expect(openDetectedFilePath).toHaveBeenCalledWith(
      'G:\\My Drive\\report.docx',
      null,
      null,
      expect.objectContaining({
        openWithSystemDefault: true,
        skipRemotePathMapping: true
      })
    )
  })

  it('reports failure without opening the stale startup-directory copy when live cwd lookup fails in popover actions', async () => {
    vi.mocked(findPathFromTerminalCwd)
      .mockRejectedValueOnce(new Error('lookup timeout'))
      .mockRejectedValueOnce(new Error('lookup timeout'))

    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: false
      }
    ])

    const actions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box',
        terminalHandle: 'term-1',
        relativeLinkPath: 'report.docx',
        relativeLinkCwd: 'G:\\My Drive'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    const openLocal = actions.secondaryActions?.find(
      (action) => action.label === 'Open on this computer'
    )
    const revealLocal = actions.secondaryActions?.find(
      (action) => action.label === 'Reveal in Finder'
    )

    await openLocal?.run()
    await revealLocal?.run()

    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(2)
  })

  it('routes promoted default primary action through fallback-capable open flow while keeping explicit Open on this computer local-only', async () => {
    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: true
      }
    ])

    const defaultActions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )

    await defaultActions.primary.run()
    expect(openDetectedFilePath).toHaveBeenCalledWith(
      'G:\\My Drive\\report.docx',
      null,
      null,
      expect.not.objectContaining({ skipRemotePathMapping: true })
    )
    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()

    vi.mocked(openDetectedFilePath).mockClear()
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'not-found',
      localPath: '/Users/me/My Drive/report.docx'
    })
    setRemotePathMappings([
      {
        id: 'gdrive',
        hostId: 'runtime:win-box',
        hostPrefix: 'G:\\My Drive',
        localPrefix: '/Users/me/My Drive',
        openLocallyByDefault: false
      }
    ])

    const explicitActions = buildFileLinkActions(
      'G:\\My Drive\\report.docx',
      null,
      null,
      {
        worktreeId: 'folder:fw-win',
        worktreePath: 'C:\\dev\\project',
        runtimeEnvironmentId: 'win-box'
      },
      { kind: 'runtime', runtimeEnvironmentId: 'win-box' }
    )
    const explicitLocal = explicitActions.secondaryActions?.find(
      (action) => action.label === 'Open on this computer'
    )
    await explicitLocal?.run()
    expect(openRemoteMappedLocalPath).toHaveBeenCalledTimes(1)
    expect(openDetectedFilePath).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining('/Users/me/My Drive/report.docx')
    )
  })
})
