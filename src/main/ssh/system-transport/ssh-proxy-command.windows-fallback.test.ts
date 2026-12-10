import type * as NodeChildProcess from 'node:child_process'
import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

vi.mock('node:child_process', async () => {
  const actual = await vi.importActual<typeof NodeChildProcess>('node:child_process')
  return { ...actual, spawn: spawnMock }
})

import { spawnProxyCommand } from './ssh-proxy-command'

const originalPlatform = process.platform

function createFakeChild(): ChildProcess {
  const child = new ChildProcess()
  Object.defineProperties(child, {
    stdin: { value: new PassThrough(), configurable: true },
    stdout: { value: new PassThrough(), configurable: true },
    stderr: { value: new PassThrough(), configurable: true }
  })
  return child
}

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.unstubAllEnvs()
  spawnMock.mockReset()
})

describe('spawnProxyCommand on Windows', () => {
  it('spawns System32 cmd.exe when ComSpec is unset or blank', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('SystemRoot', 'D:\\Windows')
    vi.stubEnv('ComSpec', '   ')
    vi.stubEnv('COMSPEC', '   ')
    spawnMock.mockImplementationOnce(() => createFakeChild())

    const handle = spawnProxyCommand(
      { kind: 'proxy-command', command: 'nc %h %p' },
      'example.com',
      22,
      'alice'
    )
    handle.sock.destroy()

    expect(spawnMock.mock.calls[0][0]).toBe('D:\\Windows\\System32\\cmd.exe')
  })

  it('uses ComSpec when set', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ComSpec', 'E:\\Custom\\cmd.exe')
    spawnMock.mockImplementationOnce(() => createFakeChild())

    const handle = spawnProxyCommand(
      { kind: 'proxy-command', command: 'nc %h %p' },
      'example.com',
      22,
      'alice'
    )
    handle.sock.destroy()

    expect(spawnMock.mock.calls[0][0]).toBe('E:\\Custom\\cmd.exe')
  })
})
