import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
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

it("opens a WSL host's staged files through its distro's share on Windows", () => {
  const userDataPath = withHost()
  expect(
    wslHostStagedFilePaths(
      userDataPath,
      'wsl-host-env',
      ['/home/me/src/projW/.orca/drops/a b.txt', '/mnt/c/Users/me/x.png'],
      'win32'
    )
  ).toEqual([
    '\\\\wsl.localhost\\Ubuntu-24.04\\home\\me\\src\\projW\\.orca\\drops\\a b.txt',
    'C:\\Users\\me\\x.png'
  ])
})

it('leaves files alone for any other server, or off Windows', () => {
  const userDataPath = withHost()
  expect(wslHostStagedFilePaths(userDataPath, 'ssh-server', ['/tmp/a'], 'win32')).toBeNull()
  expect(wslHostStagedFilePaths(userDataPath, 'wsl-host-env', ['/tmp/a'], 'darwin')).toBeNull()
})
