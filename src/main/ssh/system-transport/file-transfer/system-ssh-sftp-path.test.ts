/** Windows 11/OpenSSH 10.0p2: unescaped backslashes can write a file named C and still exit 0. */
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { translateSshArgsToSftpArgs } from './system-ssh-sftp-args'
import { quoteSftpBatchArgument, UnsupportedSftpPathError } from './system-ssh-sftp-path'
import {
  writeWindowsRemoteFile,
  type WindowsWriteSource
} from './system-ssh-windows-write-strategy'

type FakeChannel = EventEmitter & {
  stderr: EventEmitter
  stdin: { end: ReturnType<typeof vi.fn> }
  close: ReturnType<typeof vi.fn>
}

const { spawnSystemSshCommand } = vi.hoisted(() => ({
  spawnSystemSshCommand:
    vi.fn<(target: SshTarget, command: string, options?: { closeStdin?: boolean }) => FakeChannel>()
}))

vi.mock('../system-ssh-command', () => ({
  spawnSystemSshCommand
}))

describe('quoteSftpBatchArgument', () => {
  it('escapes the backslashes in a Windows client local path', () => {
    // Unescaped, sftp reads this as C:srcf.bin and fails to find the source.
    expect(quoteSftpBatchArgument('C:\\src\\f.bin')).toBe('"C:\\\\src\\\\f.bin"')
  })

  it('escapes an embedded quote, which would otherwise end the argument early', () => {
    expect(quoteSftpBatchArgument('/tmp/dq".bin')).toBe('"/tmp/dq\\".bin"')
  })

  it('refuses a line break, which would split one batch command into two', () => {
    expect(() => quoteSftpBatchArgument('/tmp/a\nrm -rf b')).toThrow(UnsupportedSftpPathError)
  })
})

it('keeps IPv6 colons in the sftp host after the last login separator', () => {
  expect(translateSshArgsToSftpArgs(['--', 'dev@corp@2001:db8::1'])).toEqual([
    '--',
    'dev@corp@[2001:db8::1]'
  ])
  expect(translateSshArgsToSftpArgs(['--', '[::1]'])).toEqual(['--', '[::1]'])
})

function makeFakeChannel(exitCode: number, stderrText = ''): FakeChannel {
  const channel: FakeChannel = Object.assign(new EventEmitter(), {
    stderr: new EventEmitter(),
    stdin: {
      end: vi.fn(() => {
        queueMicrotask(() => {
          if (stderrText) {
            channel.stderr.emit('data', Buffer.from(stderrText, 'utf8'))
          }
          channel.emit('close', exitCode, null)
        })
      })
    },
    close: vi.fn()
  })
  return channel
}

function makeCloseStdinChannel(exitCode: number): FakeChannel {
  const channel = makeFakeChannel(exitCode)
  queueMicrotask(() => {
    channel.emit('close', exitCode, null)
  })
  return channel
}

function makeSource(text: string): WindowsWriteSource {
  const bytes = Buffer.from(text, 'utf8')
  return {
    totalBytes: bytes.length,
    readChunk: (offset, maxBytes) =>
      Promise.resolve(bytes.subarray(offset, Math.min(offset + maxBytes, bytes.length))),
    withLocalFile: () => Promise.reject(new Error('unexpected sftp local file'))
  }
}

describe('writeWindowsRemoteFile pwsh fallback', () => {
  afterEach(() => {
    spawnSystemSshCommand.mockReset()
  })

  it('falls back to powershell.exe when a POSIX DefaultShell reports pwsh.exe missing with exit 127', async () => {
    const target: SshTarget = {
      id: 'win-gitbash-127',
      label: 'win-gitbash',
      source: 'manual',
      host: 'win-gitbash-127.example',
      port: 22,
      username: 'dev'
    }
    spawnSystemSshCommand.mockImplementation((_target, command, options) => {
      if (options?.closeStdin) {
        return makeCloseStdinChannel(0)
      }
      if (command.startsWith('pwsh.exe ')) {
        return makeFakeChannel(127, '/usr/bin/bash: line 1: pwsh.exe: command not found\n')
      }
      return makeFakeChannel(0)
    })

    // UNC paths decline SFTP to the remote-stdin path without touching the local sftp binary.
    await writeWindowsRemoteFile(
      target,
      '\\\\fileserver\\share\\first.txt',
      makeSource('hello'),
      {}
    )
    await writeWindowsRemoteFile(
      target,
      '\\\\fileserver\\share\\second.txt',
      makeSource('world'),
      {}
    )

    // First write probes pwsh.exe, falls back to powershell.exe, then publishes; second skips pwsh.exe.
    expect(
      spawnSystemSshCommand.mock.calls.map(([, command, options]) => [
        command.split(' ', 1)[0],
        Boolean(options?.closeStdin)
      ])
    ).toEqual([
      ['pwsh.exe', false],
      ['powershell.exe', false],
      ['powershell.exe', true],
      ['powershell.exe', false],
      ['powershell.exe', true]
    ])
  })

  it('does not fall back to powershell.exe when pwsh.exe fails a write with exit 1', async () => {
    const target: SshTarget = {
      id: 'win-pwsh-denied',
      label: 'win-pwsh-denied',
      source: 'manual',
      host: 'win-pwsh-denied.example',
      port: 22,
      username: 'dev'
    }
    spawnSystemSshCommand.mockImplementation((_target, _command, options) => {
      if (options?.closeStdin) {
        return makeCloseStdinChannel(0)
      }
      return makeFakeChannel(1, 'Access to the path is denied.\n')
    })

    await expect(
      writeWindowsRemoteFile(target, '\\\\fileserver\\share\\locked.txt', makeSource('hello'), {})
    ).rejects.toThrow(/Access to the path is denied/)

    // Only the failed pwsh.exe write and its staged-file discard run; no powershell.exe upload fallback.
    expect(
      spawnSystemSshCommand.mock.calls.map(([, command, options]) => [
        command.split(' ', 1)[0],
        Boolean(options?.closeStdin)
      ])
    ).toEqual([
      ['pwsh.exe', false],
      ['powershell.exe', true]
    ])
  })
})
