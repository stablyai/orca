import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import { clearRuntimeCompatibilityCache } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { openDocPreviewExternally } from './doc-preview-document-actions'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const HOST = 'host-1'
const ATTACHMENT = '/srv/attachments/report.html'
const initialState = useAppStore.getState()
const openFilePath = vi.fn(async () => true)
const downloadFile = vi.fn(async () => ({ canceled: false, destinationPath: 'C:\\report.docx' }))
const callHost = vi.fn()
let pairingRevision = 1

function pairHost(revision: number): void {
  pairingRevision = revision
  replaceRuntimeEnvironmentRevisions([{ id: HOST, createdAt: 1, pairingRevision: revision }])
}

const answer = (result: unknown) => ({ id: '1', ok: true, result, _meta: { runtimeId: HOST } })
const refuse = (code: string, message: string) => ({
  id: '1',
  ok: false,
  error: { code, message },
  _meta: { runtimeId: HOST }
})

/** Main's pairing fence in front of a host that honors only the grants its own pairing issued. */
async function answerAsPairedHost(args: {
  method: string
  params?: { grantId?: string }
  expectedEnvironmentPairingRevision?: number
}): Promise<unknown> {
  const { method, params, expectedEnvironmentPairingRevision: expected } = args
  if (expected !== undefined && expected !== pairingRevision) {
    return refuse('runtime_environment_changed', 'Runtime environment pairing changed')
  }
  if (method === 'status.get') {
    return createCompatibleRuntimeStatusResponse(HOST)
  }
  const grantId = `grant-of-pairing-${pairingRevision}`
  if (method === 'files.resolveTerminalPath') {
    const openTarget = { kind: 'absolute-file', absolutePath: ATTACHMENT, grantId }
    return answer({ exists: true, isDirectory: false, absolutePath: ATTACHMENT, openTarget })
  }
  if (params?.grantId !== grantId) {
    return refuse('invalid_argument', 'terminal_file_grant_expired')
  }
  return answer(
    method === 'files.statTerminalArtifact'
      ? { size: 1, isDirectory: false, mtime: 1 }
      : { contentBase64: 'eA==', bytesRead: 1, eof: true }
  )
}

function openAttachment(): void {
  openDocPreviewExternally({
    filePath: ATTACHMENT,
    relativePath: ATTACHMENT,
    worktreeId: 'folder:fw-remote',
    runtimeEnvironmentId: HOST,
    externalSshTargetId: null
  })
}

beforeEach(() => {
  callHost.mockImplementation(answerAsPairedHost)
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca' })
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: { call: callHost },
      shell: { openFilePath },
      fs: {
        downloadFile,
        startDownloadedFile: async () => ({ canceled: false, transferId: 't1' }),
        appendDownloadedFileChunk: async () => {},
        finishDownloadedFile: async () => ({ canceled: false, destinationPath: 'C:\\report.html' }),
        cancelDownloadedFile: async () => {}
      }
    }
  })
  useAppStore.setState({
    projectGroups: [
      {
        id: 'group-1',
        name: 'Remote Bots',
        parentPath: '/srv/bots',
        executionHostId: `runtime:${HOST}`,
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
        folderPath: '/srv/bots/group',
        executionHostId: `runtime:${HOST}`
      })
    ]
  })
  pairHost(1)
})

afterEach(() => {
  useAppStore.setState(initialState, true)
  registerWindowsPathAccessEnvironments(() => [])
  replaceRuntimeEnvironmentRevisions([])
  clearRuntimeCompatibilityCache()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('downloads an outside-workspace file through its host grant and opens the copy', async () => {
  openAttachment()

  await vi.waitFor(() =>
    expect([...openFilePath.mock.calls, ...vi.mocked(toast.error).mock.calls]).toHaveLength(1)
  )
  expect(toast.error).not.toHaveBeenCalled()
  expect(openFilePath).toHaveBeenCalledWith('C:\\report.html', LOCAL_EXECUTION_HOST_ID)
})

it('never opens the file of a host re-paired under the same id while the open was pending', async () => {
  callHost.mockImplementation(async (args: Parameters<typeof answerAsPairedHost>[0]) => {
    const response = await answerAsPairedHost(args)
    if (args.method === 'files.resolveTerminalPath' && pairingRevision === 1) {
      pairHost(2)
    }
    return response
  })

  openAttachment()

  await vi.waitFor(() =>
    expect([...openFilePath.mock.calls, ...vi.mocked(toast.error).mock.calls]).toHaveLength(1)
  )
  expect(openFilePath).not.toHaveBeenCalled()
})

it('downloads a file-level SSH file even when its workspace owner is unknown', async () => {
  openDocPreviewExternally({
    filePath: '/srv/repo/report.docx',
    relativePath: 'report.docx',
    worktreeId: 'repo-missing::/srv/repo',
    runtimeEnvironmentId: null,
    externalSshTargetId: 'ssh-prod'
  })

  await vi.waitFor(() =>
    expect([...openFilePath.mock.calls, ...vi.mocked(toast.error).mock.calls]).toHaveLength(1)
  )
  expect(toast.error).not.toHaveBeenCalled()
  expect(downloadFile).toHaveBeenCalledWith({
    filePath: '/srv/repo/report.docx',
    connectionId: 'ssh-prod'
  })
  expect(openFilePath).toHaveBeenCalledWith('C:\\report.docx', LOCAL_EXECUTION_HOST_ID)
})

it('offers Start for a stopped WSL host instead of asking it for a grant', async () => {
  registerWindowsPathAccessEnvironments(() => [
    {
      id: HOST,
      orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 7000, remotePort: 7001 }
    }
  ])
  useAppStore.setState({
    wslHostStatuses: {
      [HOST]: { environmentId: HOST, distro: 'Ubuntu', state: 'distro-stopped', detail: null }
    }
  })

  openAttachment()

  await vi.waitFor(() =>
    expect(toast.error).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ action: expect.objectContaining({ label: 'Start' }) })
    )
  )
  expect(callHost).not.toHaveBeenCalled()
})
