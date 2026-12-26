import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import {
  installPluginWorkerWindowsHideDefaults,
  withBunSpawnWindowsHideArgs,
  withExecFileWindowsHideArgs,
  withExecWindowsHideArgs,
  withSpawnWindowsHideArgs
} from './plugin-worker-windows-hide'

describe('plugin worker Windows hide argument helpers', () => {
  it('defaults windowsHide on spawn/spawnSync/fork overloads without mutating options', () => {
    const frozen = Object.freeze({ cwd: 'C:\\repo' })
    expect(withSpawnWindowsHideArgs(['git'])).toEqual(['git', { windowsHide: true }])
    expect(withSpawnWindowsHideArgs(['git', ['status']])).toEqual([
      'git',
      ['status'],
      { windowsHide: true }
    ])
    expect(withSpawnWindowsHideArgs(['git', ['status'], frozen])).toEqual([
      'git',
      ['status'],
      { cwd: 'C:\\repo', windowsHide: true }
    ])
    expect(frozen).not.toHaveProperty('windowsHide')
    expect(withSpawnWindowsHideArgs(['git', ['status'], undefined])).toEqual([
      'git',
      ['status'],
      { windowsHide: true }
    ])
    expect(withSpawnWindowsHideArgs(['git', frozen])).toEqual([
      'git',
      { cwd: 'C:\\repo', windowsHide: true }
    ])
    expect(withSpawnWindowsHideArgs(['git', ['status'], { windowsHide: false }])).toEqual([
      'git',
      ['status'],
      { windowsHide: false }
    ])
    // Preserve explicit null options on spawn/spawnSync so Node raises ERR_INVALID_ARG_TYPE.
    expect(withSpawnWindowsHideArgs(['git', ['status'], null], false)).toEqual([
      'git',
      ['status'],
      null
    ])
    expect(withSpawnWindowsHideArgs(['worker.js', ['--flag'], null], true)).toEqual([
      'worker.js',
      ['--flag'],
      { windowsHide: true }
    ])
  })

  it('defaults windowsHide on exec and execFile overloads while keeping callback position', () => {
    const cb = (): void => {}
    expect(withExecWindowsHideArgs(['echo hi'], true)).toEqual(['echo hi', { windowsHide: true }])
    expect(withExecWindowsHideArgs(['echo hi', cb], true)).toEqual([
      'echo hi',
      { windowsHide: true },
      cb
    ])
    expect(withExecWindowsHideArgs(['echo hi', null], false)).toEqual([
      'echo hi',
      { windowsHide: true }
    ])
    expect(withExecWindowsHideArgs(['echo hi', { windowsHide: false }, cb], true)).toEqual([
      'echo hi',
      { windowsHide: false },
      cb
    ])

    expect(withExecFileWindowsHideArgs(['agy', ['usage'], cb], true)).toEqual([
      'agy',
      ['usage'],
      { windowsHide: true },
      cb
    ])
    expect(withExecFileWindowsHideArgs(['agy', cb], true)).toEqual([
      'agy',
      { windowsHide: true },
      cb
    ])
    expect(withExecFileWindowsHideArgs(['agy', undefined, undefined, cb], true)).toEqual([
      'agy',
      undefined,
      { windowsHide: true },
      cb
    ])
    expect(withExecFileWindowsHideArgs(['agy', ['usage'], null], false)).toEqual([
      'agy',
      ['usage'],
      { windowsHide: true }
    ])
    expect(withExecFileWindowsHideArgs(['agy', ['usage'], { windowsHide: false }], false)).toEqual([
      'agy',
      ['usage'],
      { windowsHide: false }
    ])
  })

  it('defaults windowsHide on Bun.spawn and Bun.spawnSync array and object forms', () => {
    const frozen = Object.freeze({ cmd: ['agy', 'usage'] })
    expect(withBunSpawnWindowsHideArgs([['agy', 'usage']])).toEqual([
      ['agy', 'usage'],
      { windowsHide: true }
    ])
    expect(withBunSpawnWindowsHideArgs([['agy', 'usage'], null])).toEqual([
      ['agy', 'usage'],
      { windowsHide: true }
    ])
    expect(withBunSpawnWindowsHideArgs([frozen])).toEqual([
      { cmd: ['agy', 'usage'], windowsHide: true }
    ])
    expect(frozen).not.toHaveProperty('windowsHide')
    expect(withBunSpawnWindowsHideArgs([{ cmd: ['agy'], windowsHide: false }])).toEqual([
      { cmd: ['agy'], windowsHide: false }
    ])
  })
})

describe('installPluginWorkerWindowsHideDefaults', () => {
  function makeCustomPromisifyFn<TCustom extends (...args: unknown[]) => unknown>(
    impl: (...args: unknown[]) => unknown,
    customImpl: TCustom
  ): ((...args: unknown[]) => unknown) & { [promisify.custom]: TCustom } {
    return Object.assign(impl, { [promisify.custom]: customImpl })
  }

  it('no-ops off win32', () => {
    const syncEsmExports = vi.fn()
    const fakeCp = { spawn: vi.fn() }
    expect(
      installPluginWorkerWindowsHideDefaults({
        platform: 'linux',
        childProcessModule: fakeCp,
        bunRuntime: null,
        syncEsmExports
      })
    ).toBe(false)
    expect(
      installPluginWorkerWindowsHideDefaults({
        platform: 'darwin',
        childProcessModule: fakeCp,
        bunRuntime: null,
        syncEsmExports
      })
    ).toBe(false)
    expect(syncEsmExports).not.toHaveBeenCalled()
  })

  it('patches child_process, promisify.custom, ChildProcess.prototype.spawn, and non-configurable Bun methods once', async () => {
    const spawn = vi.fn()
    const spawnSync = vi.fn()
    const fork = vi.fn()
    const exec = vi.fn()
    const execCustom = vi.fn(async (...args: unknown[]) => ({ args, stdout: 'exec', stderr: '' }))
    const execSync = vi.fn()
    const execFile = vi.fn()
    const execFileCustom = vi.fn(async (...args: unknown[]) => ({
      args,
      stdout: 'execFile',
      stderr: ''
    }))
    const execFileSync = vi.fn()
    const protoSpawn = vi.fn()
    class FakeChildProcess {}
    Object.defineProperty(FakeChildProcess.prototype, 'spawn', {
      value: protoSpawn,
      writable: true,
      configurable: true
    })

    const fakeCp = {
      spawn,
      spawnSync,
      fork,
      exec: makeCustomPromisifyFn(exec, execCustom),
      execSync,
      execFile: makeCustomPromisifyFn(execFile, execFileCustom),
      execFileSync,
      ChildProcess: FakeChildProcess
    }

    const bunSpawn = vi.fn()
    const bunSpawnSync = vi.fn()
    const fakeBun = {}
    // Mirror Bun's real descriptor: writable: true, configurable: false.
    Object.defineProperty(fakeBun, 'spawn', {
      value: bunSpawn,
      writable: true,
      enumerable: true,
      configurable: false
    })
    Object.defineProperty(fakeBun, 'spawnSync', {
      value: bunSpawnSync,
      writable: true,
      enumerable: true,
      configurable: false
    })
    const syncEsmExports = vi.fn()

    expect(
      installPluginWorkerWindowsHideDefaults({
        platform: 'win32',
        childProcessModule: fakeCp,
        bunRuntime: fakeBun,
        syncEsmExports
      })
    ).toBe(true)
    expect(
      installPluginWorkerWindowsHideDefaults({
        platform: 'win32',
        childProcessModule: fakeCp,
        bunRuntime: fakeBun,
        syncEsmExports
      })
    ).toBe(false)
    expect(syncEsmExports).toHaveBeenCalledTimes(1)

    fakeCp.spawn('agy', ['usage'])
    expect(spawn).toHaveBeenCalledWith('agy', ['usage'], { windowsHide: true })
    fakeCp.spawn('agy', ['usage'], { windowsHide: false })
    expect(spawn).toHaveBeenCalledWith('agy', ['usage'], { windowsHide: false })
    fakeCp.spawnSync('agy')
    expect(spawnSync).toHaveBeenCalledWith('agy', { windowsHide: true })
    fakeCp.fork('worker.js', ['a'], null)
    expect(fork).toHaveBeenCalledWith('worker.js', ['a'], { windowsHide: true })

    await promisify(fakeCp.exec)('echo hi')
    expect(execCustom).toHaveBeenCalledWith('echo hi', { windowsHide: true })
    await promisify(fakeCp.execFile)('agy', ['usage'])
    expect(execFileCustom).toHaveBeenCalledWith('agy', ['usage'], { windowsHide: true })
    fakeCp.execSync('echo hi')
    expect(execSync).toHaveBeenCalledWith('echo hi', { windowsHide: true })
    fakeCp.execFileSync('agy', ['usage'])
    expect(execFileSync).toHaveBeenCalledWith('agy', ['usage'], { windowsHide: true })

    const instance = new FakeChildProcess()
    Reflect.apply(
      Object.getOwnPropertyDescriptor(FakeChildProcess.prototype, 'spawn')?.value,
      instance,
      [{ file: 'agy' }]
    )
    expect(protoSpawn).toHaveBeenCalledWith({ file: 'agy', windowsHide: true })

    Reflect.apply(Object.getOwnPropertyDescriptor(fakeBun, 'spawn')?.value, fakeBun, [['agy']])
    expect(bunSpawn).toHaveBeenCalledWith(['agy'], { windowsHide: true })
    Reflect.apply(Object.getOwnPropertyDescriptor(fakeBun, 'spawnSync')?.value, fakeBun, [
      { cmd: ['agy'] }
    ])
    expect(bunSpawnSync).toHaveBeenCalledWith({ cmd: ['agy'], windowsHide: true })
  })
})
