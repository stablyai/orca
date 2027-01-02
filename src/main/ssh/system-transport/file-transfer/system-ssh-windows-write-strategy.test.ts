import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '../../../../shared/remote-runtime/ssh/ssh-types'
import type { SystemSshCommandChannel } from '../system-ssh-command'
import type * as SftpTransfer from './system-ssh-sftp-transfer'
import {
  WINDOWS_STDIN_WRITE_TIMEOUT_MS,
  writeWindowsRemoteFile,
  type WindowsWriteSource
} from './system-ssh-windows-write-strategy'

const { runSftpBatch, spawnSystemSshCommand } = vi.hoisted(() => ({
  runSftpBatch:
    vi.fn<
      (
        target: SshTarget,
        commands: readonly string[],
        options?: { signal?: AbortSignal }
      ) => Promise<void>
    >(),
  spawnSystemSshCommand: vi.fn<(target: SshTarget, command: string) => SystemSshCommandChannel>()
}))

vi.mock('./system-ssh-sftp-transfer', async (importOriginal) => {
  const actual = await importOriginal<typeof SftpTransfer>()
  return {
    ...actual,
    runSftpBatch
  }
})

vi.mock('../system-ssh-command', () => ({
  spawnSystemSshCommand
}))

type FakeChannel = EventEmitter & {
  stderr: EventEmitter
  stdin: { end: ReturnType<typeof vi.fn> }
  close: ReturnType<typeof vi.fn>
}

function createFakeChannel(): {
  fake: FakeChannel
  channel: SystemSshCommandChannel
} {
  const emitter = new EventEmitter()
  const fake = Object.assign(emitter, {
    stderr: new EventEmitter(),
    stdin: { end: vi.fn() },
    close: vi.fn()
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: waitForChannelClose and writeOneStdinChunk only read EventEmitter methods, stderr, stdin.end, and close().
  return { fake, channel: fake as unknown as SystemSshCommandChannel }
}

function makeTarget(id: string): SshTarget {
  return {
    id,
    label: id,
    host: `${id}.example.invalid`,
    port: 22,
    username: 'demo'
  }
}

const source: WindowsWriteSource = {
  totalBytes: 4,
  readChunk: async () => Buffer.from('test'),
  withLocalFile: async (send) => send('/tmp/fake-upload.bin')
}

afterEach(() => {
  vi.useRealTimers()
  runSftpBatch.mockReset()
  spawnSystemSshCommand.mockReset()
})

describe('writeWindowsRemoteFile staged-write cleanup on cancel', () => {
  it('rejects immediately when aborted instead of waiting 60s for a dead discard channel', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()

    const sftpStarted = Promise.withResolvers<void>()
    runSftpBatch.mockImplementation(
      (_target, _commands, options) =>
        new Promise((_resolve, reject) => {
          sftpStarted.resolve()
          options?.signal?.addEventListener(
            'abort',
            () => {
              const err = new Error('System SSH operation was cancelled')
              err.name = 'AbortError'
              reject(err)
            },
            { once: true }
          )
        })
    )

    // Dead connection: discard channel never emits close on its own.
    const discard = createFakeChannel()
    spawnSystemSshCommand.mockReturnValue(discard.channel)

    let settledError: unknown = null
    const writePromise = writeWindowsRemoteFile(
      makeTarget('win-host-abort'),
      'C:\\Users\\demo\\file.txt',
      source,
      { signal: controller.signal }
    ).catch((error: unknown) => {
      settledError = error
    })

    await sftpStarted.promise
    controller.abort()

    // Drain microtasks at 0ms elapsed without advancing the 60s discard timeout.
    await vi.advanceTimersByTimeAsync(0)

    expect(settledError).toBeInstanceOf(Error)
    expect(settledError).toMatchObject({ name: 'AbortError' })
    expect(spawnSystemSshCommand).toHaveBeenCalledTimes(1)
    expect(discard.fake.close).not.toHaveBeenCalled()

    // Advancing past the background discard timeout closes the dead channel without unhandled rejections.
    await vi.advanceTimersByTimeAsync(WINDOWS_STDIN_WRITE_TIMEOUT_MS)
    await writePromise
    expect(discard.fake.close).toHaveBeenCalledTimes(1)
  })

  it('still awaits discardStagedWrite before throwing on a non-abort publish failure', async () => {
    runSftpBatch.mockResolvedValue(undefined)

    const publish = createFakeChannel()
    const discard = createFakeChannel()
    spawnSystemSshCommand.mockReturnValueOnce(publish.channel).mockReturnValueOnce(discard.channel)

    let settledError: unknown = null
    const writePromise = writeWindowsRemoteFile(
      makeTarget('win-host-publish-fail'),
      'C:\\Users\\demo\\other.txt',
      source,
      {}
    ).catch((error: unknown) => {
      settledError = error
    })

    await vi.waitFor(() => expect(spawnSystemSshCommand).toHaveBeenCalledTimes(1))
    publish.fake.emit('close', 1, null)

    await vi.waitFor(() => expect(spawnSystemSshCommand).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    expect(settledError).toBeNull()

    discard.fake.emit('close', 0, null)
    await writePromise
    expect(settledError).toBeInstanceOf(Error)
  })
})
