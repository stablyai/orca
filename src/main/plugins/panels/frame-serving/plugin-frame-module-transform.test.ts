import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PluginSourceTranspiled } from '../source-transpilation/plugin-source-transpile-protocol'
import { createPluginSourceModuleCompiler } from './plugin-frame-module-transform'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})

afterEach(() => {
  vi.useRealTimers()
})

it('plugin_module_transform_cache_evicts_after_idle_window_and_refreshes_on_hit', async () => {
  const idleEvictMs = 1_000
  const transpile = vi.fn(async (): Promise<PluginSourceTranspiled> => ({
    ok: true,
    code: 'export default 1\n',
    mappings: '',
    imports: []
  }))
  const compile = createPluginSourceModuleCompiler({ transpile, idleEvictMs })
  const input = {
    relativePath: 'entry.ts',
    bytes: Buffer.from('export default 1\n'),
    exists: async () => false
  }

  expect(await compile(input)).toContain('export default 1')
  expect(transpile).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(700)
  expect(await compile(input)).toContain('export default 1')
  expect(transpile).toHaveBeenCalledTimes(1)

  // 1400ms since initial compile, but only 700ms since the cache hit refreshed the window.
  vi.advanceTimersByTime(700)
  expect(await compile(input)).toContain('export default 1')
  expect(transpile).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(idleEvictMs)
  expect(vi.getTimerCount()).toBe(0)

  expect(await compile(input)).toContain('export default 1')
  expect(transpile).toHaveBeenCalledTimes(2)

  vi.advanceTimersByTime(idleEvictMs)
  expect(vi.getTimerCount()).toBe(0)
})

it('resets retained char accounting after idle eviction', async () => {
  const idleEvictMs = 1_000
  const bigCode = 'a'.repeat(34 * 1024 * 1024)
  const transpile = vi.fn(async (): Promise<PluginSourceTranspiled> => ({
    ok: true,
    code: bigCode,
    mappings: '',
    imports: []
  }))
  const compile = createPluginSourceModuleCompiler({ transpile, idleEvictMs })
  const input = {
    relativePath: 'big.ts',
    bytes: Buffer.from('export default 1\n'),
    exists: async () => false
  }

  await compile(input)
  expect(transpile).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(idleEvictMs)
  expect(vi.getTimerCount()).toBe(0)

  // If cachedChars was not reset on eviction, 34 MiB + 34 MiB exceeds 64 MiB and immediately evicts itself.
  await compile(input)
  expect(transpile).toHaveBeenCalledTimes(2)
  expect(vi.getTimerCount()).toBe(1)

  await compile(input)
  expect(transpile).toHaveBeenCalledTimes(2)

  vi.advanceTimersByTime(idleEvictMs)
  expect(vi.getTimerCount()).toBe(0)
})

it('arms no idle timer when a compiled module exceeds the cache character cap', async () => {
  const oversizedCode = 'a'.repeat(64 * 1024 * 1024 + 1)
  const transpile = vi.fn(async (): Promise<PluginSourceTranspiled> => ({
    ok: true,
    code: oversizedCode,
    mappings: '',
    imports: []
  }))
  const compile = createPluginSourceModuleCompiler({ transpile, idleEvictMs: 1_000 })

  await compile({
    relativePath: 'oversized.ts',
    bytes: Buffer.from('export default 1\n'),
    exists: async () => false
  })
  expect(transpile).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('unrefs the plugin module idle eviction timer', async () => {
  const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
  try {
    const transpile = vi.fn(async (): Promise<PluginSourceTranspiled> => ({
      ok: true,
      code: 'export default 1\n',
      mappings: '',
      imports: []
    }))
    const compile = createPluginSourceModuleCompiler({ transpile, idleEvictMs: 1_000 })

    await compile({
      relativePath: 'entry.ts',
      bytes: Buffer.from('export default 1\n'),
      exists: async () => false
    })
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1)
    expect(setTimeoutSpy.mock.results[0]?.value.hasRef()).toBe(false)

    vi.advanceTimersByTime(1_000)
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    setTimeoutSpy.mockRestore()
  }
})
