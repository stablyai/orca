import { afterEach, describe, expect, it, vi } from 'vitest'

type ExecCallback = (error: Error | null, stdout: string) => void

const mockState = vi.hoisted(
  (): {
    spawns: number
    nextOutput: string
    nextError: Error | null
    pendingCallback: ExecCallback | null
    deferNext: boolean
  } => ({
    spawns: 0,
    nextOutput: '',
    nextError: null,
    pendingCallback: null,
    deferNext: false
  })
)

vi.mock('node:fs/promises', () => ({
  access: vi.fn(async () => undefined)
}))

vi.mock('node:child_process', () => ({
  execFile: (_file: string, _args: string[], _opts: unknown, cb: ExecCallback) => {
    mockState.spawns += 1
    if (mockState.deferNext) {
      mockState.deferNext = false
      mockState.pendingCallback = cb
      return
    }
    cb(mockState.nextError, mockState.nextOutput)
  }
}))

const JIS_SNAPSHOT_JSON = JSON.stringify({
  inputSourceId: 'com.apple.keylayout.ABC',
  layoutSourceId: 'com.apple.keylayout.ABC',
  keyCharacters: {
    Minus: { unmodified: '-', shifted: '=' },
    Semicolon: { unmodified: ';', shifted: '+' }
  }
})

const US_SNAPSHOT_JSON = JSON.stringify({
  inputSourceId: 'com.apple.keylayout.US',
  layoutSourceId: 'com.apple.keylayout.US',
  keyCharacters: {
    Equal: { unmodified: '=', shifted: '+' },
    Minus: { unmodified: '-', shifted: '_' }
  }
})

describe('macos-keyboard-layout-snapshot caching', () => {
  const originalPlatform = process.platform

  afterEach(async () => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    const mod = await import('./macos-keyboard-layout-snapshot')
    mod.setMacKeyboardLayoutSnapshotCacheEnabled(false)
    mockState.spawns = 0
    mockState.nextOutput = ''
    mockState.nextError = null
    mockState.pendingCallback = null
    mockState.deferNext = false
    vi.resetModules()
  })

  it('reuses one cached snapshot across staggered reads, discards stale in-flight reads on invalidation, and retries after failures', async () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const mod = await import('./macos-keyboard-layout-snapshot')
    mod.setMacKeyboardLayoutSnapshotCacheEnabled(true)

    // Failed helper reads are not cached and retry on the next request.
    mockState.nextError = new Error('helper timeout')
    expect(await mod.readMacKeyboardLayoutSnapshot()).toBeNull()
    expect(mod.getCachedMacKeyboardLayoutKeyCharacters()).toBeNull()
    expect(mockState.spawns).toBe(1)

    // One successful read populates the cache for staggered callers with zero extra spawns.
    mockState.nextError = null
    mockState.nextOutput = JIS_SNAPSHOT_JSON
    const first = await mod.readMacKeyboardLayoutSnapshot()
    expect(first?.keyCharacters.Minus).toEqual({ unmodified: '-', shifted: '=' })
    for (let i = 0; i < 5; i++) {
      expect(await mod.readMacKeyboardLayoutSnapshot()).toBe(first)
    }
    expect(mockState.spawns).toBe(2)

    // An invalidation during an in-flight read prevents the stale snapshot from repopulating cache.
    mod.invalidateMacKeyboardLayoutSnapshot()
    mockState.deferNext = true
    const staleRead = mod.readMacKeyboardLayoutSnapshot()
    await vi.waitFor(() => expect(mockState.pendingCallback).not.toBeNull())
    mod.invalidateMacKeyboardLayoutSnapshot()
    mockState.pendingCallback?.(null, JIS_SNAPSHOT_JSON)
    await staleRead
    expect(mod.getCachedMacKeyboardLayoutKeyCharacters()).toBeNull()

    // The next read after invalidation spawns once and serves all staggered callers from cache.
    mockState.nextOutput = US_SNAPSHOT_JSON
    const refreshed = await mod.readMacKeyboardLayoutSnapshot()
    expect(refreshed?.keyCharacters.Minus).toEqual({ unmodified: '-', shifted: '_' })
    expect(mod.getCachedMacKeyboardLayoutKeyCharacters()?.Minus).toEqual({
      unmodified: '-',
      shifted: '_'
    })
    for (let i = 0; i < 5; i++) {
      expect(await mod.readMacKeyboardLayoutSnapshot()).toBe(refreshed)
    }
    expect(mockState.spawns).toBe(4)
  })
})
