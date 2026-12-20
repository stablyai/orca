import { describe, expect, it, vi } from 'vitest'
import { enrichMacosServerBrowsePermissionError } from './macos-browse-permission-error'

function errnoError(code: string, syscall: string, path: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${syscall} '${path}'`), { code, syscall, path })
}

describe('enrichMacosServerBrowsePermissionError (Refs #73745)', () => {
  it('enriches macOS EPERM for standalone node runtimes with concise mobile-safe guidance and full warning log', async () => {
    const raw = errnoError('EPERM', 'scandir', '/Users/alice/Documents')
    const logWarning = vi.fn()
    const execPath = '/Users/alice/.orca-remote/runtimes/node-abc/bin/node'

    const result = await enrichMacosServerBrowsePermissionError(raw, '/Users/alice/Documents', {
      platform: 'darwin',
      execPath,
      pid: 4242,
      probeFullDiskAccess: async () => 'denied',
      logWarning
    })

    expect(result).toBeInstanceOf(Error)
    if (!(result instanceof Error)) {
      throw new Error('Expected Error')
    }
    expect('code' in result ? result.code : undefined).toBe('EPERM')
    expect('syscall' in result ? result.syscall : undefined).toBe('scandir')
    expect('path' in result ? result.path : undefined).toBe('/Users/alice/Documents')
    expect(result.message.length).toBeLessThanOrEqual(160)
    expect(result.message).toContain('pid 4242')
    expect(result.message).toContain('FDA denied')
    expect(result.message).toContain('Remote Login')
    expect(logWarning).toHaveBeenCalledWith(
      '[files.browseServerDir] macOS directory access denied',
      expect.objectContaining({
        path: '/Users/alice/Documents',
        code: 'EPERM',
        syscall: 'scandir',
        pid: 4242,
        execPath,
        isStandaloneRuntime: true,
        fullDiskAccess: 'denied'
      })
    )
  })

  it('suppresses grant instructions when FDA is already granted, bounds stalled probes, and leaves EACCES/non-macOS errors untouched', async () => {
    const eperm = errnoError('EPERM', 'scandir', '/Users/alice/Desktop')
    const grantedResult = await enrichMacosServerBrowsePermissionError(
      eperm,
      '/Users/alice/Desktop',
      {
        platform: 'darwin',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
        pid: 99,
        probeFullDiskAccess: async () => 'granted',
        logWarning: vi.fn()
      }
    )
    expect(grantedResult).toBeInstanceOf(Error)
    if (!(grantedResult instanceof Error)) {
      throw new Error('Expected Error')
    }
    expect(grantedResult.message.length).toBeLessThanOrEqual(160)
    expect(grantedResult.message).toContain('FDA granted')
    expect(grantedResult.message).not.toContain('Grant Full Disk Access')

    // A stalled FDA probe times out cleanly to 'unknown' without masking the EPERM failure.
    const timedOutResult = await enrichMacosServerBrowsePermissionError(
      eperm,
      '/Users/alice/Documents',
      {
        platform: 'darwin',
        execPath: '/Applications/Orca.app/Contents/MacOS/Orca',
        pid: 100,
        probeTimeoutMs: 10,
        probeFullDiskAccess: () => new Promise(() => {}),
        logWarning: vi.fn()
      }
    )
    expect(timedOutResult).toBeInstanceOf(Error)
    if (!(timedOutResult instanceof Error)) {
      throw new Error('Expected Error')
    }
    expect(timedOutResult.message.length).toBeLessThanOrEqual(160)
    expect(timedOutResult.message).toContain('FDA unknown')

    // POSIX EACCES (e.g. mode 0700 folder) and non-macOS errors pass through unchanged.
    const eacces = errnoError('EACCES', 'scandir', '/Users/other/private')
    expect(
      await enrichMacosServerBrowsePermissionError(eacces, '/Users/other/private', {
        platform: 'darwin'
      })
    ).toBe(eacces)
    expect(
      await enrichMacosServerBrowsePermissionError(eperm, '/home/alice/docs', {
        platform: 'linux'
      })
    ).toBe(eperm)
  })
})
