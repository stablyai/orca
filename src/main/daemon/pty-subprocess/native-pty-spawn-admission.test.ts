import { expect, it, vi } from 'vitest'
import type { IPty } from 'node-pty'
import { spawnNativeDaemonPty } from './native-pty-spawn'

const fixtures = vi.hoisted(() => ({ spawn: vi.fn(), recover: vi.fn(), observing: false }))
vi.mock('../../pty/rust-pty-host/pty-backend', () => ({ spawnUnifiedPty: fixtures.spawn }))
vi.mock('@orca/process-host/wsl-distro-allowlist', () => ({ assertWslDistroAllowed() {} }))
vi.mock('../process-scopes/terminal-scopes-runtime', () => ({
  wrapPtySpawnInTerminalScope: (file: string, args: string[], env: Record<string, string>) => ({
    file,
    args,
    env
  })
}))
vi.mock('../../providers/shell-launch/macos/tcc-login-shell', () => ({
  hostReportsChildExitStatus: () => true,
  wrapShellSpawnForMacosTccAttribution: (file: string, args: string[]) => ({ file, args })
}))
vi.mock('./daemon-pty-physical-owner', () => ({
  createDaemonPtyPhysicalOwner: () => ({
    completion: Promise.resolve(),
    exitCode: () => null,
    recover: fixtures.recover,
    observeExit: () => {
      fixtures.observing = true
    }
  })
}))

// Only the native I/O is synthetic; exercise actual admission, ownership and recovery ordering.
it.skipIf(process.platform !== 'darwin')(
  'recovers the returned PTY when admission retires during backend discovery',
  async () => {
    const native = Promise.withResolvers<IPty>()
    fixtures.spawn.mockReturnValueOnce(native.promise)
    let current = true
    let recovered = false
    let settled = false
    const recoveryEntered = Promise.withResolvers<void>()
    const recoveryRelease = Promise.withResolvers<void>()
    fixtures.observing = false
    fixtures.recover.mockImplementationOnce(async () => {
      expect(fixtures.observing).toBe(true)
      recoveryEntered.resolve()
      await recoveryRelease.promise
      recovered = true
    })
    const proc: IPty = {
      pid: 999_999_999,
      cols: 80,
      rows: 24,
      process: '/bin/zsh',
      handleFlowControl: false,
      onData: () => ({ dispose() {} }),
      onExit: () => ({ dispose() {} }),
      write() {},
      resize() {},
      clear() {},
      kill() {},
      pause() {},
      resume() {}
    }
    const pending = spawnNativeDaemonPty({
      shellPath: '/bin/zsh',
      shellArgs: ['-i'],
      spawnCwd: '/tmp',
      env: {},
      cols: 80,
      rows: 24,
      windowsFallbackAttempts: [],
      assertCreateAllowed: () => {
        if (!current) {
          throw new Error('fixture admission retired')
        }
      }
    })
    const result = pending.then(
      () => {
        settled = true
        return null
      },
      (error: unknown) => {
        settled = true
        return error
      }
    )
    await Promise.resolve()
    current = false
    native.resolve(proc)
    const entered = await Promise.race([
      recoveryEntered.promise.then(() => true),
      result.then(() => false)
    ])
    try {
      expect(entered).toBe(true)
      expect(settled).toBe(false)
      expect(recovered).toBe(false)
    } finally {
      recoveryRelease.resolve()
    }
    expect(await result).toEqual(new Error('fixture admission retired'))
    expect(fixtures.observing).toBe(true)
    expect(recovered).toBe(true)
  }
)
