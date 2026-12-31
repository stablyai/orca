import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { RemotePathMapping } from '#shared/file-access/remote-path-mapping'
import { createGlobalSettingsFixture } from '#shared/settings/global-settings-test-fixture'
import type { ShellOpenRemoteMappedLocalResult } from '#shared/shell/opening/shell-open-types'
import { buildFileLinkActions } from './terminal-file-link-actions'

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
})
