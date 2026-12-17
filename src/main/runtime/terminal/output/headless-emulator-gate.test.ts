import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'

const grid = { cols: 80, rows: 24 }
const osc7 = (path: string) => `\x1b]7;file://localhost${path}\x07`

async function coldRuntime(controller: Partial<RuntimePtyController> = {}) {
  vi.resetModules()
  const { OrcaRuntimeService } = await import('../../orca-runtime')
  const loader = await import('../../../daemon/emulation/headless-emulator-loader')
  class ColdRuntime extends OrcaRuntimeService {
    cwd(id: string) {
      return this.terminalCwdByPtyId.get(id)
    }

    async screen(id: string) {
      const visible = await this.readHeadlessVisibleTerminalState(id)
      return visible?.lines.map((line) => line.trimEnd()).filter(Boolean)
    }
  }
  const runtime = new ColdRuntime()
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => grid,
    ...controller
  })
  expect(loader.getLoadedHeadlessEmulator()).toBeNull()
  return { runtime, loader }
}

afterEach(() => {
  vi.doUnmock('../../../daemon/emulation/headless-emulator')
  vi.doUnmock('../../../daemon/history/restoration/durable-history-replay-emulator')
})

it('keeps the seed before live OSC 7 and makes first reads wait for all earlier writes', async () => {
  const { runtime, loader } = await coldRuntime()
  const seed = `${osc7('/seed')}old\r\n`
  const live = `${osc7('/new')}new`
  runtime.seedHeadlessTerminal('p', seed)
  runtime.onPtyData('p', live, 1)
  runtime.onPtyData('p', '!', 2)
  const snapshot = runtime.serializeMainTerminalBuffer('p')
  const visible = runtime.screen('p')
  expect(loader.getLoadedHeadlessEmulator()).toBeNull()
  expect(await visible).toEqual(['old', 'new!'])
  expect(await snapshot).toMatchObject({ seq: live.length + 1, cwd: '/new' })
  expect(runtime.cwd('p')).toBe('/new')
  expect(runtime.readRecentTerminalOutput('p')).toBe(`${seed}${live}!`)
})

it('uses the default seed width until a queued resize takes effect', async () => {
  let size: typeof grid | null = null
  const { runtime } = await coldRuntime({ getSize: () => size })
  // Only Y should be clamped to column 8. X was written at column 12 before the resize.
  runtime.seedHeadlessTerminal('p', '\x1b[?1049h\x1b[1;12HX')
  size = { cols: 8, rows: 24 }
  runtime.resizeHeadlessTerminalToPtyGrid('p', 8, 24)
  runtime.onPtyData('p', '\x1b[2;12HY', 1)
  expect(await runtime.screen('p')).toEqual(['           X', '       Y'])
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject(size)
})

it('freezes renderer eligibility and declines unsequenced images that overlap live output', async () => {
  let registered = false
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => registered,
    serializeBuffer: async () => ({ ...grid, data: 'abc' })
  })
  runtime.onPtyData('late', 'abc', 1)
  registered = true
  runtime.onPtyData('overlap', 'abc', 1)
  const hydration = runtime.maybeHydrateHeadlessFromRenderer('idle')
  await expect(hydration).resolves.toBe(true)
  expect(await runtime.screen('late')).toEqual(['abc'])
  expect(await runtime.screen('overlap')).toEqual(['abc'])
  expect(await runtime.screen('idle')).toEqual(['abc'])
})

it('hydrates exactly once and only applies the uncovered live suffix', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ data: 'history\r\nabc', ...grid, seq: 3 })
  })
  const hydration = runtime.maybeHydrateHeadlessFromRenderer('p')
  runtime.onPtyData('p', 'abc', 1)
  runtime.onPtyData('p', 'def', 2)
  await expect(hydration).resolves.toBe(true)
  expect(await runtime.screen('p')).toEqual(['history', 'abcdef'])
})

it('replaces a partial mirror with the complete recovery before accepting a live suffix', async () => {
  let registered = false
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => registered,
    serializeBuffer: async () => null
  })
  runtime.onPtyData('p', 'partial', 1)
  runtime.replaceHeadlessTerminalFromRendererSnapshotForRecovery('p', { ...grid, data: 'prefix' }, [
    { data: '-middle', seq: 7 }
  ])
  registered = true
  runtime.onPtyData('p', '-suffix', 2)
  expect(await runtime.screen('p')).toEqual(['prefix-middle-suffix'])
})

it('rebases the mirror behind output arriving before a continued attach', async () => {
  const { runtime } = await coldRuntime()
  runtime.onPtyData('p', 'abc', 1)
  runtime.synchronizePtyOutputSequenceFromProvider('p', { value: 100, generation: 'continued' }, 0)
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({ seq: 103 })
})

it('replaces a pending POSIX model with the corrected WSL provider image', async () => {
  const cwd = String.raw`\\wsl.localhost\Ubuntu\home\x`
  const { runtime } = await coldRuntime({
    serializeProviderBuffer: async () => ({
      ...grid,
      cwd,
      data: 'fullabc',
      seq: 20,
      source: 'headless'
    })
  })
  runtime.onPtyData('p', `${osc7('/home/x')}abc`, 1)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  expect(await runtime.screen('p')).toEqual(['fullabc'])
  expect(runtime.cwd('p')).toBe(cwd)
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({ cwd })
})

it('retires only the exiting incarnation and never recreates its seed metadata', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: (id) => id === 'cancel',
    serializeBuffer: async () => ({ ...grid, data: 'stale' })
  })
  const hydration = runtime.maybeHydrateHeadlessFromRenderer('cancel')
  const cancelled = runtime.onPtyExit('cancel', 0)
  runtime.seedHeadlessTerminal('cancel', 'new')
  runtime.seedHeadlessTerminal('old', `${osc7('/old')}old`)
  const clear = runtime.clearHeadlessTerminalBuffer('old')
  const snapshot = runtime.serializeMainTerminalBuffer('old')
  runtime.onPtyData('other', 'other', 1)
  const exit = runtime.onPtyExit('old', 0)
  await Promise.all([exit, clear, cancelled])
  await expect(hydration).resolves.toBe(false)
  expect(await runtime.screen('cancel')).toEqual(['new'])
  expect(await snapshot).toBeNull()
  expect(await runtime.screen('other')).toEqual(['other'])
  expect(runtime.hasHeadlessTerminalState('old')).toBe(false)
  expect(runtime.cwd('old')).toBeUndefined()
  expect(runtime.readRecentTerminalOutput('old')).toBeUndefined()
})

it('keeps an exit-held image available for its first publication without reviving a live PTY', async () => {
  const { runtime } = await coldRuntime()
  const release = runtime.holdHeadlessTerminalThroughExit('p')
  runtime.onPtyData('p', 'last screen', 1)
  const exit = runtime.onPtyExit('p', 0)
  const snapshot = await runtime.serializeTerminalBuffer('p', { scrollbackRows: 20 })
  expect(snapshot?.data).toContain('last screen')
  expect(runtime.hasHeadlessTerminalState('p')).toBe(false)
  release()
  await exit
  expect(await runtime.serializeMainTerminalBuffer('p')).toBeNull()
})

it('retries a rejected chunk without another byte and preserves the queued prefix', async () => {
  const { runtime } = await coldRuntime()
  vi.doMock('../../../daemon/emulation/headless-emulator', () => {
    vi.doUnmock('../../../daemon/emulation/headless-emulator')
    throw new Error('transient import failure')
  })
  runtime.onPtyData('p', 'prefix', 1)
  runtime.onPtyData('p', 'suffix', 2)
  expect(await runtime.screen('p')).toEqual(['prefixsuffix'])
})

it('settles failed reads, clears and hydration, then accepts an independent successful load', async () => {
  const { runtime, loader } = await coldRuntime({
    hasRendererSerializer: (id) => id === 'renderer',
    serializeBuffer: async () => ({ ...grid, data: 'image' })
  })
  vi.doMock('../../../daemon/emulation/headless-emulator', () => {
    throw new Error('unavailable chunk')
  })
  const hydration = runtime.maybeHydrateHeadlessFromRenderer('renderer')
  runtime.onPtyData('p', 'lost', 1)
  const clear = runtime.clearHeadlessTerminalBuffer('p')
  const reset = runtime.resetHeadlessTerminalInputModes('p')
  const snapshot = runtime.serializeMainTerminalBuffer('p')
  await expect(hydration).resolves.toBe(false)
  await Promise.all([clear, reset])
  expect(await snapshot).toBeNull()
  vi.doUnmock('../../../daemon/emulation/headless-emulator')
  for (let i = 0; i < 200; i++) {
    runtime.onPtyData('p', 'ignored', 2)
  }
  expect(runtime.hasHeadlessTerminalState('p')).toBe(false)
  const retry = loader.preloadHeadlessEmulator()
  runtime.onPtyData('p', 'fresh', 3)
  await retry
  runtime.onPtyData('p', '!', 4)
  expect(await runtime.screen('p')).toEqual(['fresh!'])
})

it('discards an overflowing mirror without losing other terminals or stranding its readers', async () => {
  const { runtime } = await coldRuntime()
  runtime.onPtyData('p', 'before', 1)
  const snapshot = runtime.serializeMainTerminalBuffer('p')
  const clear = runtime.clearHeadlessTerminalBuffer('p')
  runtime.onPtyData('other', 'safe', 1)
  runtime.answerYieldedTerminalQueries('p', 'x'.repeat(17 * 1024 * 1024))
  await clear
  expect(await snapshot).toBeNull()
  expect(runtime.hasHeadlessTerminalState('p')).toBe(false)
  expect(await runtime.screen('other')).toEqual(['safe'])
})

it('degrades a rejected incremental replay import to checkpoint recovery', async () => {
  vi.doMock('../../../daemon/history/restoration/durable-history-replay-emulator', () => {
    throw new Error('missing replay chunk')
  })
  const { coldRestoreInfoFromIncrementalLog } =
    await import('../../../daemon/history/restoration/terminal-history-cold-restore-info')
  const restore = await coldRestoreInfoFromIncrementalLog({
    sessionId: 'p',
    meta: { ...grid, cwd: '/', startedAt: '', endedAt: null, exitCode: null },
    checkpoint: null,
    log: { generation: 0, batches: [{ seq: 1, records: [] }], truncatedTail: false }
  })
  expect(restore).toEqual({ restoreInfo: null, readFailed: true })
})
