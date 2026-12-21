import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type * as GrantModule from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { acquireTerminalArtifactGrant } from '@/runtime/files/grants/runtime-terminal-artifact-grant'
import { downloadAndOpenRemoteTerminalFile } from '@/components/terminal-pane/links/files/terminal-remote-file-download-open'
import { openDocPreviewExternally } from './doc-preview-document-actions'

vi.mock('sonner', () => ({
  toast: { error: vi.fn() }
}))
vi.mock('@/runtime/files/grants/runtime-terminal-artifact-grant', async (importOriginal) => ({
  ...(await importOriginal<typeof GrantModule>()),
  acquireTerminalArtifactGrant: vi.fn()
}))
vi.mock('@/components/terminal-pane/links/files/terminal-remote-file-download-open', () => ({
  downloadAndOpenRemoteTerminalFile: vi.fn(async () => true)
}))

const flush = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise((r) => setTimeout(r, 0))
}

const initialState = useAppStore.getState()

describe('openDocPreviewExternally', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({
      ...initialState,
      projectGroups: [
        {
          id: 'group-1',
          name: 'Remote Bots',
          parentPath: '/srv/bots',
          executionHostId: 'runtime:paired-linux',
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      folderWorkspaces: [
        makeFolderWorkspace({
          id: 'fw-remote',
          projectGroupId: 'group-1',
          name: 'Remote Bot Group',
          folderPath: '/srv/bots/group',
          executionHostId: 'runtime:paired-linux'
        })
      ]
    })
  })

  afterEach(() => {
    useAppStore.setState(initialState)
  })

  it('acquires a host artifact grant before downloading an outside-workspace remote HTML preview', async () => {
    const attachmentPath = '/srv/home/.config/orca/agent-session-attachments/example/index.html'
    vi.mocked(acquireTerminalArtifactGrant).mockResolvedValueOnce({
      absolutePath: attachmentPath,
      grantId: 'grant-attach-1',
      readOnly: false
    })

    openDocPreviewExternally({
      filePath: attachmentPath,
      relativePath: attachmentPath,
      worktreeId: 'folder:fw-remote',
      runtimeEnvironmentId: 'paired-linux',
      externalSshTargetId: null
    })
    await flush()

    expect(acquireTerminalArtifactGrant).toHaveBeenCalledWith({
      target: { kind: 'environment', environmentId: 'paired-linux' },
      worktreeId: 'folder:fw-remote',
      absolutePath: attachmentPath
    })
    expect(downloadAndOpenRemoteTerminalFile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { kind: 'environment', environmentId: 'paired-linux' },
        worktreeId: 'folder:fw-remote'
      }),
      attachmentPath,
      { grant: { terminalArtifactGrantId: 'grant-attach-1' } }
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('shows an error toast when acquiring the grant for an outside-workspace remote HTML fails', async () => {
    const attachmentPath = '/srv/home/.config/orca/agent-session-attachments/example/missing.html'
    vi.mocked(acquireTerminalArtifactGrant).mockResolvedValueOnce(null)

    openDocPreviewExternally({
      filePath: attachmentPath,
      relativePath: attachmentPath,
      worktreeId: 'folder:fw-remote',
      runtimeEnvironmentId: 'paired-linux',
      externalSshTargetId: null
    })
    await flush()

    expect(downloadAndOpenRemoteTerminalFile).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('shows an error toast when the remote host cannot stream a granted outside-workspace HTML file', async () => {
    const attachmentPath = '/srv/home/.config/orca/agent-session-attachments/example/index.html'
    vi.mocked(acquireTerminalArtifactGrant).mockResolvedValueOnce({
      absolutePath: attachmentPath,
      grantId: 'grant-attach-2',
      readOnly: false
    })
    vi.mocked(downloadAndOpenRemoteTerminalFile).mockResolvedValueOnce(false)

    openDocPreviewExternally({
      filePath: attachmentPath,
      relativePath: attachmentPath,
      worktreeId: 'folder:fw-remote',
      runtimeEnvironmentId: 'paired-linux',
      externalSshTargetId: null
    })
    await flush()

    expect(downloadAndOpenRemoteTerminalFile).toHaveBeenCalledTimes(1)
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})
