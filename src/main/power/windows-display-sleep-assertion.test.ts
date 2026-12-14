import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { resolveSpawn } from '@orca/process-host/spawn-resolution'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WindowsDisplaySleepAssertion } from './windows-display-sleep-assertion'

function createChild() {
  return Object.assign(new EventEmitter(), { stdin: new PassThrough(), kill: vi.fn(() => true) })
}

function setup() {
  const child = createChild()
  const replacement = createChild()
  const spawn = vi.fn((_spec: ProcessSpec) => replacement).mockReturnValueOnce(child)
  const shouldRetry = vi.fn(() => true)
  const assertion = new WindowsDisplaySleepAssertion({
    logger: { warn: vi.fn() },
    platform: 'win32',
    shouldRetry,
    spawn
  })
  return { assertion, child, replacement, shouldRetry, spawn }
}

describe('WindowsDisplaySleepAssertion', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('ties one hidden system and display request to the lifetime of the stdin pipe', () => {
    const { assertion, child, spawn } = setup()
    assertion.start('on')
    assertion.start('update')
    expect(spawn).toHaveBeenCalledOnce()
    const { file, args, options } = resolveSpawn(spawn.mock.calls[0][0], 'win32')
    expect(file).toMatch(/\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i)
    expect(options).toMatchObject({
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'ignore', 'ignore']
    })
    expect(args.slice(0, -1)).toEqual([
      '-NoProfile',
      '-NonInteractive',
      '-WindowStyle',
      'Hidden',
      '-Command'
    ])
    const script = args.at(-1)
    expect(script).toContain('DllImport("kernel32.dll")')
    expect(script).toContain('SetThreadExecutionState(0x80000003)')
    expect(script).toMatch(/ReadToEnd\(\).*finally.*SetThreadExecutionState\(0x80000000\)/s)

    assertion.stop('idle')
    assertion.dispose()
    expect(child.stdin.writableEnded).toBe(true)
    child.emit('exit', 0, null)
    child.stdin.emit('error', new Error('late pipe error'))
    child.emit('close')
    vi.runAllTimers()
    expect(child.kill).not.toHaveBeenCalled()
    expect(child.listenerCount('error')).toBe(0)
    expect(child.stdin.listenerCount('error')).toBe(0)
    expect(spawn).toHaveBeenCalledOnce()
  })

  it('kills only a stuck helper and ignores its late errors after a new hold starts', () => {
    const { assertion, child, replacement, spawn } = setup()
    assertion.start('on')
    assertion.stop('off')
    assertion.stop('off')
    assertion.start('on')
    expect(child.kill).not.toHaveBeenCalled()
    vi.runOnlyPendingTimers()
    expect(child.kill).toHaveBeenCalledOnce()
    child.emit('error', new Error('late error'))
    child.emit('exit', null, 'SIGTERM')
    child.emit('close')
    assertion.start('update')
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(replacement.stdin.writableEnded).toBe(false)
    assertion.dispose()
    expect(replacement.stdin.writableEnded).toBe(true)
    replacement.emit('close')
  })

  it('backs off after a failed spawn or unexpected exit and cancels pending retries', () => {
    const { assertion, child, replacement, spawn } = setup()
    assertion.start('on')
    child.emit('error', new Error('spawn failed'))
    child.emit('close')
    expect(child.listenerCount('exit')).toBe(0)
    assertion.start('update')
    expect(spawn).toHaveBeenCalledOnce()
    vi.advanceTimersToNextTimer()
    expect(spawn).toHaveBeenCalledTimes(2)
    replacement.emit('exit', 1, null)
    replacement.emit('close')
    assertion.start('update')
    expect(spawn).toHaveBeenCalledTimes(2)
    assertion.dispose()
    vi.runAllTimers()
    expect(spawn).toHaveBeenCalledTimes(2)
  })

  it('checks system ownership before retrying a broken pipe', () => {
    const { assertion, child, shouldRetry, spawn } = setup()
    assertion.start('on')
    child.stdin.emit('error', new Error('broken pipe'))
    child.emit('exit', 1, null)
    child.emit('close')
    shouldRetry.mockReturnValue(false)
    vi.advanceTimersToNextTimer()
    expect(shouldRetry).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledOnce()
    assertion.dispose()
  })
})
