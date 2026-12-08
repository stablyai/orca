import { afterEach, expect, it, vi } from 'vitest'
import { runProcessSync } from '@orca/process-host'
import { forgetUnregisteredWslDistro, listWslDistros } from './distro-catalog'

vi.mock('@orca/process-host', () => ({ runProcess: vi.fn(), runProcessSync: vi.fn() }))
vi.mock('./wsl-installation', () => ({
  peekWslInstallation: vi.fn(() => 'present'),
  peekWslInstallationAndRefreshIfDue: vi.fn(() => 'present'),
  readWslInstallation: vi.fn()
}))
vi.mock('./wsl-discovery-change', () => ({ notifyWslDiscoveryChanged: vi.fn() }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps a distro name outside ASCII on the sync wsl.exe --list path', () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  const listed = Buffer.from('开发环境\r\nUbuntu\r\n', 'utf16le')
  // Like the real host: bytes only when asked for; otherwise UTF-16LE read as UTF-8 text.
  vi.mocked(runProcessSync).mockImplementation((spec) => ({
    code: 0,
    signal: null,
    stdout: listed.toString('utf8'),
    stdoutBytes: spec.captureStdoutAsBytes ? listed : undefined,
    stderr: '',
    timedOut: false
  }))

  expect(listWslDistros()).toEqual(['开发环境', 'Ubuntu'])
})

// Runs after the test above, which cached ['开发环境', 'Ubuntu'] as the lifetime list.
it('drops a distro wsl.exe refused as unregistered, without listing again', () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' })
  vi.mocked(runProcessSync).mockClear()
  forgetUnregisteredWslDistro('ubuntu')
  expect(listWslDistros()).toEqual(['开发环境'])
  expect(runProcessSync).not.toHaveBeenCalled()
})
