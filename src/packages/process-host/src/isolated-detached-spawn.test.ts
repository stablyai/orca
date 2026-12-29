import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { spawnProcess } = vi.hoisted(() => ({ spawnProcess: vi.fn() }))
vi.mock('./run-process', () => ({ spawnProcess }))

import {
  buildWindowsEnvironmentBlock,
  setIsolatedSpawner,
  spawnDetachedWithoutInheritance,
  type IsolatedSpawner
} from './isolated-detached-spawn'

const originalPlatform = process.platform

function onPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform })
}

describe('spawnDetachedWithoutInheritance', () => {
  afterEach(() => {
    setIsolatedSpawner(null)
    onPlatform(originalPlatform)
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    spawnProcess.mockReset()
  })

  it('hands the native spawner a libuv-shaped command line and environment block', async () => {
    onPlatform('win32')
    let exit: (code: number) => void = () => {}
    const spawner = vi.fn<IsolatedSpawner>((_file, _line, _cwd, _env, onExit) => {
      exit = onExit
      return { pid: 42, exitWatchError: null }
    })
    setIsolatedSpawner(spawner)

    const child = spawnDetachedWithoutInheritance({
      program: 'C:\\Windows\\System32\\wsl.exe',
      args: ['--exec', '/bin/sh', '-c', 'echo "hi"'],
      cwd: 'C:\\Users\\me',
      env: { WSL_UTF8: '1' }
    })
    await once(child, 'spawn')
    const exited = once(child, 'exit')
    exit(3)

    expect(child.pid).toBe(42)
    expect(await exited).toEqual([3, null])
    expect(spawner).toHaveBeenCalledWith(
      'C:\\Windows\\System32\\wsl.exe',
      'C:\\Windows\\System32\\wsl.exe --exec /bin/sh -c "echo \\"hi\\""',
      'C:\\Users\\me',
      expect.stringMatching(/WSL_UTF8=1\0/),
      expect.any(Function)
    )
    expect(spawnProcess).not.toHaveBeenCalled()
  })

  it('reports exits like libuv: its own kill as a signal, any other exit as the code', async () => {
    onPlatform('win32')
    const exits: ((code: number) => void)[] = []
    let nextPid = 100
    setIsolatedSpawner((_file, _line, _cwd, _env, onExit) => {
      exits.push(onExit)
      return { pid: nextPid++, exitWatchError: null }
    })
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const stopped = spawnDetachedWithoutInheritance({ program: 'C:\\wsl.exe' })
    const killed = spawnDetachedWithoutInheritance({ program: 'C:\\wsl.exe' })

    expect(killed.kill()).toBe(true)
    expect(processKill).toHaveBeenCalledWith(101, 'SIGTERM')
    const stoppedExit = once(stopped, 'exit')
    const killedExit = once(killed, 'exit')
    // The holder exits 1 when its distro stops; TerminateProcess also leaves 1.
    exits[0](1)
    exits[1](1)

    expect(await stoppedExit).toEqual([1, null])
    expect(await killedExit).toEqual([null, 'SIGTERM'])
    expect(killed.kill()).toBe(false)
  })

  it('refuses to kill a child whose exit it cannot watch, since its pid may be reused', async () => {
    onPlatform('win32')
    setIsolatedSpawner(() => ({ pid: 77, exitWatchError: 5, breakawayDenied: false }))
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const child = spawnDetachedWithoutInheritance({ program: 'C:\\wsl.exe' })
    await once(child, 'spawn')

    expect(child.pid).toBe(77)
    expect(child.kill()).toBe(false)
    expect(processKill).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('pid 77 is untracked'))
  })

  it('rejects a WSL distro outside the allowlist before spawning', () => {
    onPlatform('win32')
    vi.stubEnv('ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST', 'allowed-distro')
    const spawner = vi.fn<IsolatedSpawner>()
    setIsolatedSpawner(spawner)

    expect(() =>
      spawnDetachedWithoutInheritance({
        program: 'C:\\Windows\\System32\\wsl.exe',
        args: ['-d', 'not-allowed-distro', '--exec', 'true']
      })
    ).toThrow()
    expect(spawner).not.toHaveBeenCalled()
  })
})

describe('buildWindowsEnvironmentBlock', () => {
  it('picks ASCII-first case-insensitive aliases, skips undefined values, and keeps empty overrides', () => {
    const block = buildWindowsEnvironmentBlock(
      {
        Path: 'C:\\Old',
        PATH: 'C:\\New',
        wsl_utf8: '0',
        WSL_UTF8: '1',
        Foo: 'kept',
        FOO: undefined
      },
      { SystemRoot: 'C:\\Windows', PATH: 'C:\\Parent' }
    )
    expect(block).toBe('Foo=kept\0PATH=C:\\New\0SystemRoot=C:\\Windows\0WSL_UTF8=1\0\0')

    const emptyOverride = buildWindowsEnvironmentBlock(
      { Path: 'C:\\Old', PATH: '' },
      { Path: 'C:\\Parent', SystemRoot: 'C:\\Windows' }
    )
    expect(emptyOverride).toBe('PATH=\0SystemRoot=C:\\Windows\0\0')
  })

  it('inherits required parent variables using the ASCII-first defined alias', () => {
    const fromAliases = buildWindowsEnvironmentBlock(
      {},
      { Path: 'C:\\ParentOld', PATH: 'C:\\ParentNew' }
    )
    expect(fromAliases).toBe('PATH=C:\\ParentNew\0\0')

    const skippingUndefined = buildWindowsEnvironmentBlock(
      {},
      { Path: undefined, PATH: 'C:\\ParentNew', SystemRoot: 'C:\\Windows', SYSTEMROOT: undefined }
    )
    expect(skippingUndefined).toBe('PATH=C:\\ParentNew\0SystemRoot=C:\\Windows\0\0')
  })
})
