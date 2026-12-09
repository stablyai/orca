import { describe, expect, it, vi } from 'vitest'
import {
  createClipboardPublisher,
  createWslgSessionDetector,
  isWslgSession
} from './clipboard-text-publisher'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/app', commandLine: { getSwitchValue: () => '' } },
  clipboard: { clear: vi.fn(), writeText: vi.fn() }
}))

function harness(clearCacheFirst: boolean, exitCode = 0) {
  const events: string[] = []
  const publisher = createClipboardPublisher({
    isWayland: () => true,
    helperPath: () => '/helper',
    run: async () => {
      events.push('helper')
      return { code: exitCode, signal: null, stdout: '', stderr: '', timedOut: false }
    },
    clearCache: () => events.push('clear'),
    clearCacheFirst: () => clearCacheFirst,
    write: () => {
      events.push('electron-write')
    },
    validate: async (text) => text
  })
  return { events, publisher }
}

describe('clipboard text publisher cache clearing', () => {
  it('clears the Chromium cache after the helper owns the clipboard', async () => {
    const { events, publisher } = harness(false)
    await publisher.publishText('copied')
    expect(events).toEqual(['helper', 'clear'])
  })

  it('under WSLg clears before the helper so its ownership is the last change', async () => {
    const { events, publisher } = harness(true)
    await publisher.publishText('copied')
    await publisher.publishText('again')
    expect(events).toEqual(['clear', 'helper', 'clear', 'helper'])
  })

  it('under WSLg still rejects a failed helper write after clearing first', async () => {
    const { events, publisher } = harness(true, 70)
    await expect(publisher.publishText('copied')).rejects.toThrow('Wayland clipboard write failed')
    expect(events).toEqual(['clear', 'helper'])
  })

  it('does not clear after a failed helper write outside WSLg', async () => {
    const { events, publisher } = harness(false, 70)
    await expect(publisher.publishText('copied')).rejects.toThrow('Wayland clipboard write failed')
    expect(events).toEqual(['helper'])
  })
})

describe('isWslgSession', () => {
  it('detects WSL from its environment on Linux only', () => {
    expect(isWslgSession({ WSL_DISTRO_NAME: 'Ubuntu' }, 'linux')).toBe(true)
    expect(isWslgSession({ WSL_INTEROP: '/run/WSL/1_interop' }, 'linux')).toBe(true)
    expect(isWslgSession({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBe(false)
    expect(isWslgSession({ WSL_DISTRO_NAME: ' ' }, 'linux')).toBe(false)
    expect(isWslgSession({ WSL_DISTRO_NAME: 'Ubuntu' }, 'win32')).toBe(false)
  })

  it('detects WSL from the kernel release when the environment was scrubbed', () => {
    expect(isWslgSession({}, 'linux', '6.6.87.2-microsoft-standard-WSL2\n')).toBe(true)
    expect(isWslgSession({}, 'linux', '6.8.0-49-generic\n')).toBe(false)
    expect(isWslgSession({}, 'darwin', '6.6.87.2-microsoft-standard-WSL2')).toBe(false)
  })
})

describe('createWslgSessionDetector', () => {
  it('reads the kernel release once and reuses the answer', async () => {
    const readKernelRelease = vi.fn(async () => '6.6.87.2-microsoft-standard-WSL2')
    const detect = createWslgSessionDetector({ env: {}, platform: 'linux', readKernelRelease })
    expect(await detect()).toBe(true)
    expect(await detect()).toBe(true)
    expect(readKernelRelease).toHaveBeenCalledTimes(1)
  })

  it('treats an unreadable kernel release as not WSLg', async () => {
    const readKernelRelease = vi.fn(async () => {
      throw new Error('ENOENT')
    })
    const detect = createWslgSessionDetector({ env: {}, platform: 'linux', readKernelRelease })
    expect(await detect()).toBe(false)
    expect(await detect()).toBe(false)
    expect(readKernelRelease).toHaveBeenCalledTimes(1)
  })

  it('skips the read when the environment already identifies WSL or the OS is not Linux', () => {
    const readKernelRelease = vi.fn(async () => '')
    expect(
      createWslgSessionDetector({
        env: { WSL_DISTRO_NAME: 'Ubuntu' },
        platform: 'linux',
        readKernelRelease
      })()
    ).toBe(true)
    expect(createWslgSessionDetector({ env: {}, platform: 'darwin', readKernelRelease })()).toBe(
      false
    )
    expect(readKernelRelease).not.toHaveBeenCalled()
  })
})
