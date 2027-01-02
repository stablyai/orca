import { randomBytes } from 'node:crypto'
import { chmod, lstat, rm, rmdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isMacLaunchdIncumbentIdentity } from './macos-daemon-fork-reason'
import { classifyHandoverFailureDetail } from '../../launch/daemon-live-handover-gate'
import { stagingEndpointsFor } from '../../launch/daemon-live-handover-rebind'
import { SHORT_DAEMON_SOCKET_DIR_PREFIX } from '../../endpoint/publication/daemon-socket-endpoint-path'

describe('macOS staged handover guards', () => {
  it('identifies launchd incumbents fail-closed while allowing Electron-fork incumbents to hand over via fork', () => {
    const userDataPath = '/Users/alice/Library/Application Support/Orca'

    expect(isMacLaunchdIncumbentIdentity(null, userDataPath)).toBe(true)
    expect(isMacLaunchdIncumbentIdentity(undefined, userDataPath)).toBe(true)
    expect(isMacLaunchdIncumbentIdentity({}, userDataPath)).toBe(true)
    expect(isMacLaunchdIncumbentIdentity({ spawnerExecPath: null }, userDataPath)).toBe(true)
    expect(isMacLaunchdIncumbentIdentity({ spawnerExecPath: '   ' }, userDataPath)).toBe(true)
    // Non-absolute spawnerExecPath fails closed instead of downgrading.
    expect(isMacLaunchdIncumbentIdentity({ spawnerExecPath: 'node' }, userDataPath)).toBe(true)
    expect(
      isMacLaunchdIncumbentIdentity(
        {
          providerSpawn: true,
          spawnerExecPath: '/Applications/Orca.app/Contents/MacOS/Orca'
        },
        userDataPath
      )
    ).toBe(true)
    // Case-insensitive match covers APFS case-variant paths.
    expect(
      isMacLaunchdIncumbentIdentity(
        {
          spawnerExecPath:
            '/Users/alice/Library/Application Support/Orca/daemon-host/macos/terminal-host-abc/app.noindex/orca agents.app/Contents/MacOS/orca agents'
        },
        userDataPath
      )
    ).toBe(true)
    expect(
      isMacLaunchdIncumbentIdentity(
        {
          spawnerExecPath: `${userDataPath}/daemon-host/macos/terminal-host-abc/custom`
        },
        userDataPath
      )
    ).toBe(true)

    expect(
      isMacLaunchdIncumbentIdentity(
        { spawnerExecPath: '/Applications/Orca.app/Contents/MacOS/Orca' },
        userDataPath
      )
    ).toBe(false)
    expect(
      isMacLaunchdIncumbentIdentity(
        {
          providerSpawn: false,
          spawnerExecPath: '/Users/alice/Applications/Orca.app/Contents/MacOS/Orca'
        },
        userDataPath
      )
    ).toBe(false)
  })

  it.skipIf(process.platform === 'win32')(
    'creates private short socket dirs on sun_path overflow and rejects untrusted dirs with prepare_failed classification',
    async () => {
      const uniqueTag = randomBytes(6).toString('hex')
      const longRuntimeDir = `/Users/${'a'.repeat(72)}-${uniqueTag}/Library/Application Support/Orca/daemon`
      const staged = stagingEndpointsFor(longRuntimeDir, `${longRuntimeDir}/daemon-v74.sock`)
      expect(staged.stagingSocket.startsWith(SHORT_DAEMON_SOCKET_DIR_PREFIX)).toBe(true)
      const socketDir = dirname(staged.stagingSocket)
      await rm(socketDir, { recursive: true, force: true })
      try {
        await staged.ensureStagingSocketDir()
        const entry = await lstat(socketDir)
        expect(entry.isDirectory()).toBe(true)
        expect(entry.mode & 0o077).toBe(0)

        // Untrusted group/other-writable socket dir must fail with underlying reason and prepare_failed telemetry.
        await chmod(socketDir, 0o777)
        let caught: unknown = null
        try {
          await staged.ensureStagingSocketDir()
        } catch (error) {
          caught = error
        }
        expect(caught).toBeInstanceOf(Error)
        expect(caught instanceof Error ? caught.message : '').toContain(
          'is not a private directory owned by this user'
        )
        expect(classifyHandoverFailureDetail(caught, 'staged_launch')).toBe(
          'staged_launch_prepare_failed'
        )
      } finally {
        await rm(socketDir, { recursive: true, force: true }).catch(() => {})
        await rmdir(dirname(socketDir)).catch(() => {})
      }
    }
  )
})
