import childProcess from 'node:child_process'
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

  it.each(['spawn', 'spawnSync'] as const)(
    'preserves inherited and non-enumerable options for Bun.%s without mutating the caller object',
    (method) => {
      const spy = vi.fn()
      const fakeBun: Record<string, unknown> = { spawn: vi.fn(), spawnSync: vi.fn() }
      fakeBun[method] = spy
      installPluginWorkerWindowsHideDefaults({
        platform: 'win32',
        childProcessModule: {},
        bunRuntime: fakeBun,
        syncEsmExports: vi.fn()
      })
      const wrapped: unknown = fakeBun[method]
      if (typeof wrapped !== 'function') {
        throw new Error(`expected Bun.${method} to remain a function`)
      }

      const inherited: Record<string, unknown> = Object.create({
        cmd: ['agy', 'usage'],
        stdout: 'pipe'
      })
      Reflect.apply(wrapped, fakeBun, [inherited])
      const inheritedCallArg: unknown = spy.mock.calls[0]?.[0]
      expect(inheritedCallArg).toMatchObject({
        cmd: ['agy', 'usage'],
        stdout: 'pipe',
        windowsHide: true
      })
      expect(inheritedCallArg).not.toBe(inherited)
      expect('windowsHide' in inherited).toBe(false)

      const inheritedFalse: Record<string, unknown> = Object.create({
        cmd: ['agy', 'usage'],
        windowsHide: false
      })
      Reflect.apply(wrapped, fakeBun, [inheritedFalse])
      expect(spy.mock.calls[1]?.[0]).toBe(inheritedFalse)
      expect(inheritedFalse.windowsHide).toBe(false)

      const nonEnum: Record<string, unknown> = {}
      Object.defineProperty(nonEnum, 'cmd', { value: ['agy', 'usage'], enumerable: false })
      Reflect.apply(wrapped, fakeBun, [nonEnum])
      const nonEnumCallArg = spy.mock.calls[2]?.[0]
      expect(nonEnumCallArg).not.toBe(nonEnum)
      expect(nonEnumCallArg.cmd).toEqual(['agy', 'usage'])
      expect(nonEnumCallArg.windowsHide).toBe(true)
      expect(Object.getOwnPropertyDescriptor(nonEnumCallArg, 'cmd')?.enumerable).toBe(false)
      expect('windowsHide' in nonEnum).toBe(false)

      const nonEnumFalse: Record<string, unknown> = {}
      Object.defineProperty(nonEnumFalse, 'cmd', { value: ['agy', 'usage'], enumerable: false })
      Object.defineProperty(nonEnumFalse, 'windowsHide', { value: false, enumerable: false })
      Reflect.apply(wrapped, fakeBun, [nonEnumFalse])
      expect(spy.mock.calls[3]?.[0]).toBe(nonEnumFalse)
      expect(nonEnumFalse.windowsHide).toBe(false)
    }
  )

  it('preserves getter receivers for private fields on real Node spawnSync and Bun spawn/spawnSync', () => {
    class OwnCwdOptions {
      #cwd: string
      constructor(cwd: string) {
        this.#cwd = cwd
        Object.defineProperty(this, 'cwd', {
          enumerable: true,
          configurable: true,
          get(this: OwnCwdOptions) {
            return this.#cwd
          }
        })
      }
    }
    class ProtoCwdOptions {
      #cwd: string
      constructor(cwd: string) {
        this.#cwd = cwd
      }
      get cwd(): string {
        return this.#cwd
      }
    }
    class BunOwnCmdOptions {
      #cmd: string[]
      constructor(cmd: string[]) {
        this.#cmd = cmd
        Object.defineProperty(this, 'cmd', {
          enumerable: true,
          configurable: true,
          get(this: BunOwnCmdOptions) {
            return this.#cmd
          }
        })
      }
    }
    class BunProtoCmdOptions {
      #cmd: string[]
      constructor(cmd: string[]) {
        this.#cmd = cmd
      }
      get cmd(): string[] {
        return this.#cmd
      }
    }
    class ExplicitFalseGetterOptions {
      #windowsHide: boolean
      #cmd: string[]
      constructor(cmd: string[], windowsHide: boolean) {
        this.#cmd = cmd
        this.#windowsHide = windowsHide
      }
      get cmd(): string[] {
        return this.#cmd
      }
      get windowsHide(): boolean {
        return this.#windowsHide
      }
    }

    const fakeCp = { ...childProcess }
    const bunSpawn = vi.fn()
    const bunSpawnSync = vi.fn()
    const fakeBun: Record<string, unknown> = { spawn: bunSpawn, spawnSync: bunSpawnSync }
    installPluginWorkerWindowsHideDefaults({
      platform: 'win32',
      childProcessModule: fakeCp,
      bunRuntime: fakeBun,
      syncEsmExports: vi.fn()
    })

    const cwd = process.cwd()
    for (const opts of [
      new OwnCwdOptions(cwd),
      new ProtoCwdOptions(cwd),
      Object.freeze(new OwnCwdOptions(cwd))
    ]) {
      const directResult = fakeCp.spawnSync(
        process.execPath,
        ['-e', 'process.stdout.write(process.cwd())'],
        opts as childProcess.SpawnSyncOptions
      )
      expect(directResult.status).toBe(0)
      expect(directResult.stdout.toString('utf8')).toBe(cwd)
      expect('windowsHide' in opts).toBe(false)
    }

    const wrappedBunSpawn = fakeBun.spawn as (...args: unknown[]) => unknown
    const wrappedBunSpawnSync = fakeBun.spawnSync as (...args: unknown[]) => unknown
    const cmd = ['agy', 'usage']
    for (const [spy, wrappedFn] of [
      [bunSpawn, wrappedBunSpawn],
      [bunSpawnSync, wrappedBunSpawnSync]
    ] as const) {
      for (const opts of [
        new BunOwnCmdOptions(cmd),
        new BunProtoCmdOptions(cmd),
        Object.freeze(new BunOwnCmdOptions(cmd))
      ]) {
        Reflect.apply(wrappedFn, fakeBun, [opts])
        const received = spy.mock.lastCall?.[0] as Record<string, unknown>
        expect(received).not.toBe(opts)
        expect(received.cmd).toBe(cmd)
        expect(received.windowsHide).toBe(true)
        expect(Object.getPrototypeOf(received)).toBe(Object.getPrototypeOf(opts))
        expect('windowsHide' in opts).toBe(false)
      }

      const explicitFalse = new ExplicitFalseGetterOptions(cmd, false)
      Reflect.apply(wrappedFn, fakeBun, [explicitFalse])
      expect(spy.mock.lastCall?.[0]).toBe(explicitFalse)
      expect(explicitFalse.windowsHide).toBe(false)

      const nonConfigurableUndefined = Object.defineProperties(
        {},
        {
          cmd: { value: cmd, enumerable: false, configurable: false },
          windowsHide: { value: undefined, enumerable: false, configurable: false }
        }
      ) as Record<string, unknown>
      Reflect.apply(wrappedFn, fakeBun, [nonConfigurableUndefined])
      const nonConfigReceived = spy.mock.lastCall?.[0] as Record<string, unknown>
      expect(nonConfigReceived).not.toBe(nonConfigurableUndefined)
      expect(nonConfigReceived.cmd).toBe(cmd)
      expect(nonConfigReceived.windowsHide).toBe(true)
      expect(Object.getOwnPropertyDescriptor(nonConfigReceived, 'cmd')?.enumerable).toBe(false)
      expect(nonConfigurableUndefined.windowsHide).toBeUndefined()
    }
  })
})
