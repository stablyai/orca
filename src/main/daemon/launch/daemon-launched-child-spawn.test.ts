import { describe, expect, it, vi } from 'vitest'
import type * as ProcessHost from '@orca/process-host'

vi.mock('@orca/process-host', async (importOriginal) => ({
  ...(await importOriginal<typeof ProcessHost>()),
  spawnProcess: vi.fn(() => ({}))
}))

import { ORCA_APPIMAGE_SOURCE_PATH_ENV } from '../../pty/rust-pty-host/rust-pty-binary-path'
import {
  spawnDaemonChildProcess,
  type DaemonChildSpawnOptions
} from './daemon-launched-child-spawn'

describe('spawnDaemonChildProcess AppImage source', () => {
  it('tells a mount-launched daemon which AppImage to resolve its extracted copy from', async () => {
    const appImagePath = '/home/user/Applications/orca-linux.AppImage'
    const options: DaemonChildSpawnOptions = {
      entryPath: '/tmp/.mount_orca-Test01/resources/app.asar/out/main/daemon-entry.js',
      forkEntryPath: '/tmp/.mount_orca-Test01/resources/app.asar/out/main/daemon-entry.js',
      appImage: {
        appImagePath,
        entryPathInAppDir: 'resources/app.asar/out/main/daemon-entry.js',
        appPathInAppDir: 'resources/app.asar',
        appVersion: '1.4.316'
      },
      userDataPath: '/home/user/.config/orca',
      socketPath: '/run/user/1000/orca/daemon.sock',
      tokenPath: '/run/user/1000/orca/daemon.token',
      pidPath: '/run/user/1000/orca/daemon.pid',
      launchNonce: 'nonce',
      macosLoginSessionWatch: false
    }
    delete process.env.APPIMAGE
    delete process.env.ORCA_APPIMAGE_SOURCE_PATH
    spawnDaemonChildProcess(options, false)
    const { spawnProcess } = await import('@orca/process-host')
    const calls = vi.mocked(spawnProcess).mock.calls
    expect(calls).toHaveLength(1)
    expect(calls[0]?.[0].env?.[ORCA_APPIMAGE_SOURCE_PATH_ENV]).toBe(appImagePath)
  })
})
