import type * as WindowsPathExecutableModule from './windows-path-executable'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  resolveAsync: vi.fn<(...args: unknown[]) => Promise<string>>(),
  spawnNativeProcess: vi.fn()
}))

vi.mock('./windows-path-executable', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsPathExecutableModule>()
  return { ...actual, resolveWindowsPathExecutableAsync: state.resolveAsync }
})
vi.mock('./native-process-spawn', () => ({ spawnNativeProcess: state.spawnNativeProcess }))

import { runProcess } from './run-process'

const originalPlatform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('runProcess Windows async PATH lookup lifecycle', () => {
  it('honors timeoutMs and signal abort during stalled lookup without double-invoking spec.launch', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    state.resolveAsync.mockReturnValue(new Promise<string>(() => {}))

    const launch = vi.fn(() => null)
    const onChildTerminated = vi.fn()
    const onTreeTerminationVerified = vi.fn()
    const timedOut = await runProcess({
      program: 'git',
      args: ['status'],
      timeoutMs: 25,
      launch,
      onChildTerminated,
      onTreeTerminationVerified
    })
    expect(timedOut).toEqual({ code: null, signal: null, stdout: '', stderr: '', timedOut: true })
    expect(launch).toHaveBeenCalledTimes(1)
    expect(onChildTerminated).toHaveBeenCalledTimes(1)
    expect(onTreeTerminationVerified).toHaveBeenCalledTimes(1)

    const ac = new AbortController()
    setTimeout(() => ac.abort(), 15)
    expect((await runProcess({ program: 'git', signal: ac.signal })).timedOut).toBe(false)
    expect(state.spawnNativeProcess).not.toHaveBeenCalled()
  })

  it('rejects disallowed WSL before PATH lookup and invokes spec.launch only once on fallback', async () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.stubEnv('ORCA_INTERNAL_WSL_DISTRO_ALLOWLIST', 'ubuntu')
    await expect(runProcess({ program: 'wsl.exe', args: ['-d', 'Debian'] })).rejects.toThrow()
    expect(state.resolveAsync).not.toHaveBeenCalled()

    state.resolveAsync.mockResolvedValue('C:\\Git\\cmd\\git.exe')
    state.spawnNativeProcess.mockImplementation(() => {
      throw new Error('spawn-stop')
    })
    const launch = vi.fn(() => null)
    await expect(runProcess({ program: 'git', launch })).rejects.toThrow('spawn-stop')
    expect(launch).toHaveBeenCalledTimes(1)
  })
})
