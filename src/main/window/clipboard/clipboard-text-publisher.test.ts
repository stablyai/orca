import { describe, expect, it, vi } from 'vitest'
import { createClipboardPublisher } from './clipboard-text-publisher'

vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => '/app', commandLine: { getSwitchValue: () => '' } },
  clipboard: { clear: vi.fn(), writeText: vi.fn() }
}))

function harness(
  clearCacheFirst: boolean,
  exitCode = 0,
  helperPath: () => Promise<string> = async () => '/helper'
) {
  const events: string[] = []
  const publisher = createClipboardPublisher({
    isWayland: () => true,
    helperPath,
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

  it('under WSLg keeps the clipboard when the helper path cannot be resolved', async () => {
    const { events, publisher } = harness(true, 0, () => Promise.reject(new Error('no helper')))
    await expect(publisher.publishText('copied')).rejects.toThrow('no helper')
    expect(events).toEqual([])
  })

  it('does not clear after a failed helper write outside WSLg', async () => {
    const { events, publisher } = harness(false, 70)
    await expect(publisher.publishText('copied')).rejects.toThrow('Wayland clipboard write failed')
    expect(events).toEqual(['helper'])
  })
})
