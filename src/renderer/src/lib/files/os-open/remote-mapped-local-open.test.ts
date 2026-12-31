import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import type { RemotePathMapping } from '#shared/file-access/remote-path-mapping'
import type { ShellOpenRemoteMappedLocalResult } from '#shared/shell/opening/shell-open-types'
import {
  openRemoteMappedLocalFile,
  tryOpenRemoteMappedLocalDefault,
  tryOpenRemoteSourceOwnerLinkLocally
} from './remote-mapped-local-open'

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() }
}))

const WIN_HOST = 'runtime:win-desktop' as const
const openRemoteMappedLocalPath = vi.fn<() => Promise<ShellOpenRemoteMappedLocalResult>>()

const defaultMapping: RemotePathMapping = {
  id: 'gdrive',
  hostId: WIN_HOST,
  hostPrefix: 'G:\\My Drive',
  localPrefix: '/Users/me/My Drive',
  openLocallyByDefault: true
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('window', { api: { shell: { openRemoteMappedLocalPath } } })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('remote-mapped-local-open', () => {
  it('opens explicitly mapped files and shows clear toasts when missing or outside mapping', async () => {
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'opened',
      localPath: '/Users/me/My Drive/report.docx'
    })
    await expect(
      openRemoteMappedLocalFile({
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.docx',
        mode: 'open'
      })
    ).resolves.toEqual({ status: 'opened', localPath: '/Users/me/My Drive/report.docx' })
    expect(toast.error).not.toHaveBeenCalled()

    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'not-found',
      localPath: '/Users/me/My Drive/missing.docx'
    })
    await openRemoteMappedLocalFile({
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\missing.docx',
      mode: 'open'
    })
    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining('/Users/me/My Drive/missing.docx')
    )

    vi.mocked(toast.error).mockClear()
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'outside-mapping',
      localPath: '/Users/me/My Drive/escape.docx'
    })
    await openRemoteMappedLocalFile({
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\escape.docx',
      mode: 'open'
    })
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('outside the mapped local'))
  })

  it('opens locally on default click when enabled and falls back cleanly when missing or disabled', async () => {
    // Disabled mapping falls back without even calling IPC.
    await expect(
      tryOpenRemoteMappedLocalDefault({
        settings: { remotePathMappings: [{ ...defaultMapping, openLocallyByDefault: false }] },
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).resolves.toBe('fallback')
    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()

    // Enabled mapping with existing local copy handles the click directly.
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'opened',
      localPath: '/Users/me/My Drive/report.docx'
    })
    await expect(
      tryOpenRemoteMappedLocalDefault({
        settings: { remotePathMappings: [defaultMapping] },
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).resolves.toBe('handled')
    expect(openRemoteMappedLocalPath).toHaveBeenCalledWith({
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\report.docx',
      mode: 'open',
      requireDefaultEnabled: true
    })

    // Missing local copy falls back to existing host open without error toast.
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'not-found',
      localPath: '/Users/me/My Drive/unsynced.docx'
    })
    await expect(
      tryOpenRemoteMappedLocalDefault({
        settings: { remotePathMappings: [defaultMapping] },
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\unsynced.docx'
      })
    ).resolves.toBe('fallback')
    expect(toast.error).not.toHaveBeenCalled()

    // Symlink escape on default click is blocked with an error toast, never silently ignored.
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'outside-mapping',
      localPath: '/Users/me/My Drive/symlink.docx'
    })
    await expect(
      tryOpenRemoteMappedLocalDefault({
        settings: { remotePathMappings: [defaultMapping] },
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\symlink.docx'
      })
    ).resolves.toBe('handled')
    expect(toast.error).toHaveBeenCalledTimes(1)
  })

  it('never intercepts local source owners', async () => {
    await expect(
      tryOpenRemoteSourceOwnerLinkLocally({
        settings: { remotePathMappings: [defaultMapping] },
        sourceOwner: { kind: 'local' },
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).resolves.toBe(false)
    expect(openRemoteMappedLocalPath).not.toHaveBeenCalled()
  })

  it('treats an unconfirmed Linux launch as handled without remote fallback or error toast', async () => {
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'unconfirmed',
      localPath: '/Users/me/My Drive/report.docx'
    })
    await expect(
      tryOpenRemoteMappedLocalDefault({
        settings: { remotePathMappings: [defaultMapping] },
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.docx'
      })
    ).resolves.toBe('handled')
    expect(toast.error).not.toHaveBeenCalled()

    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'unconfirmed',
      localPath: '/Users/me/My Drive/report.docx'
    })
    await expect(
      openRemoteMappedLocalFile({
        hostId: WIN_HOST,
        remotePath: 'G:\\My Drive\\report.docx',
        mode: 'open'
      })
    ).resolves.toEqual({ status: 'unconfirmed', localPath: '/Users/me/My Drive/report.docx' })
    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledTimes(1)
  })

  it('forwards htmlHash only for HTML targets and omits heading anchors for Markdown files', async () => {
    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'opened',
      localPath: '/Users/me/My Drive/guide.md'
    })
    await expect(
      tryOpenRemoteSourceOwnerLinkLocally({
        settings: { remotePathMappings: [defaultMapping] },
        sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'win-desktop' },
        remotePath: 'G:\\My Drive\\guide.md',
        anchor: 'setup'
      })
    ).resolves.toBe(true)
    expect(openRemoteMappedLocalPath).toHaveBeenLastCalledWith({
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\guide.md',
      mode: 'open',
      requireDefaultEnabled: true
    })

    openRemoteMappedLocalPath.mockResolvedValueOnce({
      status: 'opened',
      localPath: '/Users/me/My Drive/report.html'
    })
    await expect(
      tryOpenRemoteSourceOwnerLinkLocally({
        settings: { remotePathMappings: [defaultMapping] },
        sourceOwner: { kind: 'runtime', runtimeEnvironmentId: 'win-desktop' },
        remotePath: 'G:\\My Drive\\report.html',
        anchor: 'section'
      })
    ).resolves.toBe(true)
    expect(openRemoteMappedLocalPath).toHaveBeenLastCalledWith({
      hostId: WIN_HOST,
      remotePath: 'G:\\My Drive\\report.html',
      mode: 'open',
      requireDefaultEnabled: true,
      htmlHash: '#section'
    })
  })
})
