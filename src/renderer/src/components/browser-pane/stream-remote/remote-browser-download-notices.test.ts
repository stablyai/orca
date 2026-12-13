// @vitest-environment happy-dom
// QA: a relayed WSL host page's download went into the WSL host's workspace, and the Mac's toast
// named it there with no way to save it to the Mac.
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn<(message: string, options?: Clickable) => void>(),
    loading: vi.fn(),
    error: vi.fn(),
    dismiss: vi.fn(),
    info: vi.fn()
  }),
  downloadRemoteRuntimeFile: vi.fn(),
  callRuntimeRpc: vi.fn(async () => {})
}))

vi.mock('sonner', () => ({ toast: mocks.toast }))
vi.mock('@/i18n/i18n', () => ({
  translate: (_key: string, fallback: string, values?: Record<string, string>) =>
    fallback.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => values?.[name] ?? '')
}))
vi.mock('@/runtime/rpc/environment-revisions/runtime-environment-revision', async (actual) => ({
  ...(await actual<object>()),
  captureRuntimeEnvironmentRequestRevision: () => undefined
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.callRuntimeRpc }))
vi.mock('@/runtime/files/reads/runtime-remote-file-download', () => ({
  downloadRemoteRuntimeFile: mocks.downloadRemoteRuntimeFile
}))
vi.mock('@/runtime/hosts/display/execution-host-display-label', () => ({
  selectExecutionHostDisplayLabel: () => 'orca-qa-bots1 (WSL)'
}))
vi.mock('@/lib/files/os-open/local-file-manager-label', () => ({
  getLocalFileManager: () => 'finder'
}))

import { showRemoteBrowserDownloadNotice } from './remote-browser-download-notices'

const TARGET = { kind: 'environment' as const, environmentId: 'relayed-wsl:machine:wsl%3Abots1' }
const WORKTREE = 'id:repo::/home/qa/src/projW'

type Clickable = {
  action?: { label: string; onClick: (event: { preventDefault: () => void }) => void }
}

beforeEach(() => {
  vi.clearAllMocks()
})

it("saves a download the page wrote into the server's workspace to this computer", async () => {
  mocks.downloadRemoteRuntimeFile.mockResolvedValue({
    canceled: false,
    destinationPath: '/Users/me/Downloads/report.pdf'
  })
  showRemoteBrowserDownloadNotice(
    {
      type: 'downloadFinished',
      download: {
        downloadId: 'd1',
        status: 'completed',
        savePath: '',
        remoteDestination: {
          workspaceRelativePath: '.orca/browser-downloads/report.pdf',
          hostLabel: 'orca-qa-bots1 (WSL)'
        },
        error: null
      }
    },
    TARGET,
    WORKTREE
  )

  const options = mocks.toast.success.mock.calls[0]?.[1]
  expect(options?.action?.label).toBe('Save to this computer')
  options?.action?.onClick({ preventDefault: () => {} })
  await vi.waitFor(() =>
    expect(mocks.toast.success).toHaveBeenLastCalledWith(
      'Saved to /Users/me/Downloads/report.pdf',
      expect.anything()
    )
  )
  // Read from the server's workspace through the same target the page streams from.
  expect(mocks.downloadRemoteRuntimeFile).toHaveBeenCalledWith(
    expect.objectContaining({
      target: TARGET,
      worktreeSelector: WORKTREE,
      relativePath: '.orca/browser-downloads/report.pdf'
    }),
    'report.pdf'
  )
  // Nothing is held on a server for this toast.
  expect(mocks.callRuntimeRpc).not.toHaveBeenCalled()
})
