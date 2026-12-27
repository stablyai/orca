import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import { downloadRuntimeFileToClient } from '@/runtime/files/reads/runtime-file-default-app-open'
import { showDownloadedFileToast } from '@/lib/files/download/downloaded-file-toast'
import {
  downloadAndRevealRemoteTerminalFile,
  runTerminalFileDownload
} from './terminal-remote-file-download-open'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: vi.fn(),
    success: vi.fn()
  }
}))

vi.mock('@/runtime/files/reads/runtime-file-default-app-open', async (orig) => {
  const actual = await orig<Record<string, unknown>>()
  return {
    ...actual,
    downloadRuntimeFileToClient: vi.fn()
  }
})

vi.mock('@/lib/files/download/downloaded-file-toast', () => ({
  showDownloadedFileToast: vi.fn()
}))

const remoteContext: RuntimeFileOperationArgs = {
  target: { kind: 'environment', environmentId: 'env-remote' },
  worktreeId: 'wt-1',
  worktreePath: '/srv/repo',
  connectionId: undefined
}

describe('downloadAndRevealRemoteTerminalFile and runTerminalFileDownload', () => {
  const openInFileManager = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        api: {
          shell: { openInFileManager }
        }
      }
    })
  })

  it('reveals the downloaded copy without duplicate save toast when reveal succeeds', async () => {
    vi.mocked(downloadRuntimeFileToClient).mockResolvedValue({
      canceled: false,
      destinationPath: '/Users/me/Downloads/report.pdf'
    })
    openInFileManager.mockResolvedValue({ ok: true })

    await downloadAndRevealRemoteTerminalFile(remoteContext, '/srv/repo/report.pdf')

    expect(openInFileManager).toHaveBeenCalledWith(
      '/Users/me/Downloads/report.pdf',
      LOCAL_EXECUTION_HOST_ID
    )
    expect(toast.error).not.toHaveBeenCalled()
    expect(showDownloadedFileToast).not.toHaveBeenCalled()
  })

  it('preserves saved-file confirmation when reveal fails on a current request', async () => {
    vi.mocked(downloadRuntimeFileToClient).mockResolvedValue({
      canceled: false,
      destinationPath: '/Users/me/Downloads/report.pdf'
    })
    openInFileManager.mockResolvedValue({ ok: false, reason: 'launch-failed' })

    await downloadAndRevealRemoteTerminalFile(remoteContext, '/srv/repo/report.pdf')

    expect(toast.error).toHaveBeenCalledTimes(1)
    expect(showDownloadedFileToast).toHaveBeenCalledWith('/Users/me/Downloads/report.pdf')
  })

  it('suppresses stale reveal error toast when superseded mid-IPC while keeping save confirmation', async () => {
    vi.mocked(downloadRuntimeFileToClient).mockResolvedValue({
      canceled: false,
      destinationPath: '/Users/me/Downloads/report.pdf'
    })
    let current = true
    let resolveReveal!: (value: { ok: false; reason: 'not-found' }) => void
    openInFileManager.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveReveal = resolve
        })
    )

    const pending = downloadAndRevealRemoteTerminalFile(remoteContext, '/srv/repo/report.pdf', {
      isCurrent: () => current
    })
    await vi.waitFor(() => {
      expect(openInFileManager).toHaveBeenCalledTimes(1)
    })
    current = false
    resolveReveal({ ok: false, reason: 'not-found' })
    await pending

    expect(toast.error).not.toHaveBeenCalled()
    expect(showDownloadedFileToast).toHaveBeenCalledWith('/Users/me/Downloads/report.pdf')
  })

  it('confirms a committed download without revealing when superseded before reveal starts', async () => {
    let current = true
    vi.mocked(downloadRuntimeFileToClient).mockImplementation(async () => {
      current = false
      return { canceled: false, destinationPath: '/Users/me/Downloads/report.pdf' }
    })

    await downloadAndRevealRemoteTerminalFile(remoteContext, '/srv/repo/report.pdf', {
      isCurrent: () => current
    })

    expect(openInFileManager).not.toHaveBeenCalled()
    expect(toast.error).not.toHaveBeenCalled()
    expect(showDownloadedFileToast).toHaveBeenCalledWith('/Users/me/Downloads/report.pdf')
  })

  it('suppresses stale reveal error toasts for local file and local directory reveals', async () => {
    vi.mocked(downloadRuntimeFileToClient).mockResolvedValue(null)
    let fileCurrent = true
    openInFileManager.mockImplementationOnce(async () => {
      fileCurrent = false
      return { ok: false, reason: 'not-found' }
    })

    await downloadAndRevealRemoteTerminalFile(remoteContext, '/Users/me/local.txt', {
      isCurrent: () => fileCurrent
    })
    expect(openInFileManager).toHaveBeenNthCalledWith(
      1,
      '/Users/me/local.txt',
      LOCAL_EXECUTION_HOST_ID
    )
    expect(toast.error).not.toHaveBeenCalled()

    let dirCurrent = true
    openInFileManager.mockImplementationOnce(async () => {
      dirCurrent = false
      return { ok: false, reason: 'launch-failed' }
    })

    await runTerminalFileDownload('reveal', remoteContext, '/Users/me/docs', {
      isDirectory: true,
      canRevealLocally: true,
      grant: null,
      isCurrent: () => dirCurrent
    })
    expect(openInFileManager).toHaveBeenNthCalledWith(2, '/Users/me/docs', LOCAL_EXECUTION_HOST_ID)
    expect(openInFileManager).toHaveBeenCalledTimes(2)
    expect(toast.error).not.toHaveBeenCalled()
  })
})
