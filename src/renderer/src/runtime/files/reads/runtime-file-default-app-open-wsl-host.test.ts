import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerWindowsPathAccessEnvironments } from '@/lib/files/os-open/windows-path-access'
import { openRuntimeFileWithDefaultApp } from './runtime-file-default-app-open'
import { downloadAndOpenRemoteTerminalFile } from '@/components/terminal-pane/links/files/terminal-remote-file-download-open'

const WINDOWS_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Orca'
const MAC_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) Orca'

const openFilePath = vi.fn(async () => true)
const downloadFile = vi.fn()

const WSL_HOST = {
  id: 'wsl-ubuntu',
  orcadDeployment: { kind: 'wsl' as const, distro: 'Ubuntu', localPort: 7000, remotePort: 7001 }
}
const SERVER = { id: 'paired-server', orcadDeployment: undefined }

function hostFile(environmentId: string) {
  return {
    target: { kind: 'environment' as const, environmentId },
    filePath: '/home/me/repo/notes.md',
    relativePath: 'notes.md',
    worktreeId: 'wt-1'
  }
}

beforeEach(() => {
  openFilePath.mockClear()
  downloadFile.mockReset()
  vi.stubGlobal('window', { api: { shell: { openFilePath }, fs: { downloadFile } } })
  vi.stubGlobal('navigator', { userAgent: WINDOWS_AGENT })
  registerWindowsPathAccessEnvironments(() => [WSL_HOST, SERVER])
})

afterEach(() => {
  vi.unstubAllGlobals()
  registerWindowsPathAccessEnvironments(() => [])
})

describe('default-app open of a WSL host file (#63251)', () => {
  it('opens a file of a distro this Windows desktop runs in place, owned by its host', async () => {
    await expect(openRuntimeFileWithDefaultApp(hostFile('wsl-ubuntu'))).resolves.toBe(true)
    expect(openFilePath).toHaveBeenCalledWith('/home/me/repo/notes.md', 'runtime:wsl-ubuntu')
    expect(downloadFile).not.toHaveBeenCalled()
  })

  it('opens a host-granted file outside the workspace in place, without asking the host to stream it', async () => {
    const opened = await downloadAndOpenRemoteTerminalFile(
      { ...hostFile('wsl-ubuntu'), worktreePath: '/home/me/repo', worktreeId: 'wt-1' },
      '/tmp/report.pdf',
      { grant: { terminalArtifactGrantId: 'grant-1' } }
    )
    expect(opened).toBe(true)
    expect(openFilePath).toHaveBeenCalledWith('/tmp/report.pdf', 'runtime:wsl-ubuntu')
  })

  it('never hands another server’s path to this computer’s shell', async () => {
    await openRuntimeFileWithDefaultApp(hostFile('paired-server')).catch(() => undefined)
    expect(openFilePath).not.toHaveBeenCalledWith(expect.anything(), 'runtime:paired-server')
  })

  it('keeps the download path off Windows, where no distro share exists', async () => {
    vi.stubGlobal('navigator', { userAgent: MAC_AGENT })
    await openRuntimeFileWithDefaultApp(hostFile('wsl-ubuntu')).catch(() => undefined)
    expect(openFilePath).not.toHaveBeenCalledWith(expect.anything(), 'runtime:wsl-ubuntu')
  })

  it('keeps the download path in a web client, which has no Windows shell', async () => {
    vi.stubGlobal('window', {
      __ORCA_WEB_CLIENT__: true,
      api: { shell: { openFilePath }, fs: { downloadFile } }
    })
    await openRuntimeFileWithDefaultApp(hostFile('wsl-ubuntu')).catch(() => undefined)
    expect(openFilePath).not.toHaveBeenCalledWith(expect.anything(), 'runtime:wsl-ubuntu')
  })
})
