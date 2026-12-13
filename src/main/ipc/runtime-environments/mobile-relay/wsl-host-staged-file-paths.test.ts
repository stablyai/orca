import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { writeWslHostDeployment } from '../../../../shared/remote-runtime/host-store/wsl-host-deployment-store'
import { wslHostStagedFilePaths } from './wsl-host-staged-file-paths'

function withHost(): string {
  const userDataPath = mkdtempSync(join(tmpdir(), 'wsl-host-staged-'))
  writeWslHostDeployment(userDataPath, 'wsl-host-env', {
    kind: 'wsl',
    distro: 'Ubuntu-24.04',
    localPort: 41000,
    remotePort: 6768,
    environmentId: 'wsl-host-env',
    createdAt: 1
  })
  return userDataPath
}

const STAGED = '/home/me/src/projW/.orca/drops/a b.txt'
const ready = { platform: 'win32' as const, ready: (id: string) => id === 'wsl-host-env' }

it("opens a WSL host's staged files through its distro's share on Windows", () => {
  expect(
    wslHostStagedFilePaths(withHost(), 'wsl-host-env', [STAGED, `${STAGED}.2`], ready)
  ).toEqual({
    files: [
      '\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\src\\projW\\.orca\\drops\\a b.txt',
      '\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\src\\projW\\.orca\\drops\\a b.txt.2'
    ]
  })
})

it.each([
  ['a Windows drive under /mnt', '/mnt/c/Users/me/x.png'],
  ['a relative path', 'home/me/src/projW/.orca/drops/a.txt'],
  ['a Windows path', 'C:\\Users\\me\\x.png'],
  ['a share path', '\\\\wsl.localhost\\Ubuntu-24.04\\etc\\shadow'],
  ['a path outside the staging folder', '/etc/shadow'],
  ['the staging folder itself', '/home/me/src/projW/.orca/drops/'],
  ['a path climbing out of it', '/home/me/src/projW/.orca/drops/../../../../etc/shadow']
])('refuses %s', (_label, file) => {
  expect(wslHostStagedFilePaths(withHost(), 'wsl-host-env', [STAGED, file], ready)).toEqual({
    refused: { code: 'invalid_argument', message: expect.any(String) }
  })
})

it('refuses before touching the share while the WSL host is not ready', () => {
  const notReady = vi.fn(() => false)
  expect(
    wslHostStagedFilePaths(withHost(), 'wsl-host-env', [STAGED], {
      platform: 'win32',
      ready: notReady
    })
  ).toEqual({ refused: { code: 'remote_runtime_unavailable', message: expect.any(String) } })
  expect(notReady).toHaveBeenCalledWith('wsl-host-env')
})

it('leaves files alone for any other server, or off Windows', () => {
  const userDataPath = withHost()
  expect(wslHostStagedFilePaths(userDataPath, 'ssh-server', ['/tmp/a'], ready)).toBeNull()
  expect(
    wslHostStagedFilePaths(userDataPath, 'wsl-host-env', ['/tmp/a'], {
      ...ready,
      platform: 'darwin'
    })
  ).toBeNull()
})
