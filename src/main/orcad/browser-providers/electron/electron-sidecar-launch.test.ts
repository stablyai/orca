import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnProcess } from '@orca/process-host'
import { readRuntimeMetadataAsync } from '../../../runtime/rpc/server/runtime-metadata'
import { reserveLoopbackPort } from './loopback-port-reservation'
import { launchElectronSidecarRuntime } from './electron-sidecar-launch'
import type { ElectronSidecarProfile } from './electron-sidecar-profile'

class FakeStream extends EventEmitter {
  resume(): void {}
}

class FakeChildProcess extends EventEmitter {
  stdout = new FakeStream()
  stderr = new FakeStream()
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
}

vi.mock('@orca/process-host', () => ({
  spawnProcess: vi.fn()
}))

vi.mock('../../../runtime/rpc/server/runtime-metadata', () => ({
  readRuntimeMetadataAsync: vi.fn()
}))

vi.mock('./loopback-port-reservation', () => ({
  reserveLoopbackPort: vi.fn()
}))

afterEach(() => {
  vi.restoreAllMocks()
})

describe('launchElectronSidecarRuntime', () => {
  it('decodes a multibyte character split across stdout chunks without replacement', async () => {
    const fakeChild = new FakeChildProcess()
    vi.mocked(reserveLoopbackPort).mockResolvedValueOnce(0)
    vi.mocked(readRuntimeMetadataAsync).mockResolvedValue(null)
    vi.mocked(spawnProcess).mockImplementationOnce(() => {
      queueMicrotask(() => {
        // "A" + first byte of U+00E9, then the trailing byte + "!".
        fakeChild.stdout.emit('data', Buffer.from([0x41, 0xc3]))
        fakeChild.stdout.emit('data', Buffer.from([0xa9, 0x21]))
        fakeChild.exitCode = 1
        fakeChild.emit('exit', 1, null)
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch only uses event/stream/exit fields.
      return fakeChild as unknown as ReturnType<typeof spawnProcess>
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch only reads profile.path.
    const profile = { path: '/tmp/orca-sidecar-test-76276' } as unknown as ElectronSidecarProfile

    await expect(
      launchElectronSidecarRuntime({
        executablePath: '/bin/orca-fake',
        profile,
        request: vi.fn(),
        onSpawn: () => {}
      })
    ).rejects.toThrow(/sidecar output: Aé!/)
  })

  it("includes the child's output tail in the thrown error when startup fails", async () => {
    const fakeChild = new FakeChildProcess()
    vi.mocked(reserveLoopbackPort).mockResolvedValueOnce(0)
    vi.mocked(readRuntimeMetadataAsync).mockResolvedValue(null)
    vi.mocked(spawnProcess).mockImplementationOnce(() => {
      // Emit after launch attaches stream listeners, before the metadata read resolves.
      queueMicrotask(() => {
        fakeChild.stderr.emit('data', Buffer.from('FATAL: dbus failed to connect\n'))
        fakeChild.exitCode = 1
        fakeChild.emit('exit', 1, null)
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch only uses event/stream/exit fields.
      return fakeChild as unknown as ReturnType<typeof spawnProcess>
    })

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: launch only reads profile.path.
    const profile = { path: '/tmp/orca-sidecar-test-76276' } as unknown as ElectronSidecarProfile

    await expect(
      launchElectronSidecarRuntime({
        executablePath: '/bin/orca-fake',
        profile,
        request: vi.fn(),
        onSpawn: () => {}
      })
    ).rejects.toThrow(/no runtime metadata; sidecar output: FATAL: dbus failed to connect/)
  })
})
