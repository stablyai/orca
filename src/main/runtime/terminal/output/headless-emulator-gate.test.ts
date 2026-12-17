import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { coldRuntime, grid, osc7 } from './headless-emulator-gate.test-fixture'

afterEach(() => {
  vi.doUnmock('../../../daemon/emulation/headless-emulator')
  vi.doUnmock('../../../daemon/history/restoration/durable-history-replay-emulator')
})

it.each([false, true])(
  'never publishes a replacement PTY to a pending snapshot (hold=%s)',
  async (held) => {
    const { runtime } = await coldRuntime()
    const release = held ? runtime.holdHeadlessTerminalThroughExit('p') : undefined
    runtime.seedHeadlessTerminal('p', 'OLD')
    const mobile = runtime.serializeTerminalBuffer('p')
    const desktop = runtime.serializeHiddenOutputRecoveryBuffer('p')
    const exit = runtime.onPtyExit('p', 0)
    runtime.seedHeadlessTerminal('p', 'NEW')
    expect(await mobile).toBeNull()
    expect(await desktop).toBeNull()
    expect(await runtime.screen('p')).toEqual(['NEW'])
    release?.()
    await exit
  }
)

it('allows an in-flight publication to finish from its own held model after exit', async () => {
  const { runtime } = await coldRuntime()
  const release = runtime.holdHeadlessTerminalThroughExit('p')
  runtime.seedHeadlessTerminal('p', 'OLD')
  const pending = runtime.serializeTerminalBuffer('p')
  const exit = runtime.onPtyExit('p', 0)
  expect((await pending)?.data).toContain('OLD')
  release()
  await exit
})

it('checks the pending Antigravity redraw before rejecting a prompt as blocked', async () => {
  const fixture = (file: string) =>
    readFileSync(join(__dirname, '../../__fixtures__', file), 'utf8')
  const { runtime } = await coldRuntime({
    getSize: () => ({ cols: 120, rows: 40 }),
    getForegroundProcess: async () => 'agy'
  })
  const handle = runtime.registerAgent('p', 'antigravity')
  const composer = fixture('antigravity-ready-account-info-hidden.txt')
    .split(/\r?\n/)
    .slice(0, 11)
    .join('\r\n')
    .replace('\x1b[>4m\x1b[=0;1u', '')
  runtime.onPtyData('p', fixture('antigravity-dialog-trust-workspace.txt'), 1)
  runtime.onPtyData('p', composer, 2)
  runtime.onPtyData('p', '\x1b[6A\t\t   Gemini 3.8 Flash (High)\x1b[K\r\n', 3)
  const wait = runtime.getTerminalInteractiveWait(handle)
  const guard = runtime['createAgentPromptPermissionGuard'](
    handle,
    'p',
    new AbortController().signal
  )
  const [blocked] = await Promise.all([wait, guard])
  expect(blocked).toBeNull()
})

it('reads the pending Claude question before admitting a mailbox Enter', async () => {
  const { runtime } = await coldRuntime({ getForegroundProcess: async () => 'claude' })
  runtime.registerAgent('p')
  runtime.onPtyData(
    'p',
    'Which color?\r\n❯ 1. Red\r\n  2. Blue\r\nEnter to select · Esc to cancel',
    1
  )
  await runtime['preparePtyScreenBeforeEnter']('p')
  expect(runtime['isPtyAwaitingUserInput']('p')).toBe(true)
  runtime.onPtyData('p', '\x1b[2J\x1b[HReady', 2)
  await runtime['preparePtyScreenBeforeEnter']('p')
  expect(runtime['isPtyBlockedForMailDelivery']('p')).toBe(false)
})

it('withholds Claude mail during a synchronized frame or an unrepainted reflow', async () => {
  let size = grid
  const { runtime } = await coldRuntime({ getSize: () => size })
  runtime.registerAgent('p')
  runtime.onPtyData(
    'p',
    '\x1b[?2026hWhich?\r\n❯ 1. Red\r\n  2. Blue\r\nEnter to select · Esc to cancel',
    1
  )
  await runtime['preparePtyScreenBeforeEnter']('p')
  expect(runtime['isPtyBlockedForMailDelivery']('p')).toBe(true)
  runtime.onPtyData('p', '\x1b[2J\x1b[HReady\x1b[?2026l', 2)
  await runtime['preparePtyScreenBeforeEnter']('p')
  expect(runtime['isPtyBlockedForMailDelivery']('p')).toBe(false)
  size = { cols: 100, rows: 24 }
  runtime.reflowHeadlessTerminalToPtyGrid('p', size.cols, size.rows)
  await runtime['preparePtyScreenBeforeEnter']('p')
  expect(runtime['isPtyBlockedForMailDelivery']('p')).toBe(true)
})

it('withholds Enter if neither the pending mirror nor a provider can rule out a dialog', async () => {
  const { runtime } = await coldRuntime({ getForegroundProcess: async () => 'claude' })
  const handle = runtime.registerAgent('p')
  vi.doMock('../../../daemon/emulation/headless-emulator', () => {
    throw new Error('unavailable chunk')
  })
  runtime.seedHeadlessTerminal('p', 'unreadable')
  await runtime['preparePtyScreenBeforeEnter']('p')
  expect(runtime['isPtyBlockedForMailDelivery']('p')).toBe(true)
  expect(await runtime.getTerminalInteractiveWait(handle)).toBeUndefined()
})

it('detects a seeded trust dialog on the very first interactive wait', async () => {
  const { runtime } = await coldRuntime({ getForegroundProcess: async () => 'claude' })
  const handle = runtime.registerAgent('p')
  runtime.seedHeadlessTerminal(
    'p',
    'Do you trust this folder?\r\n\r\n❯ 1. Yes, I trust this folder\r\n  2. Cancel\r\n\r\nEnter to select · ↑/↓ to navigate · Esc to cancel\r\n'
  )
  expect(await runtime.getTerminalInteractiveWait(handle)).toMatchObject({
    source: 'prompt-text',
    reason: 'agent-trust-workspace'
  })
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

it('uses a provider projection on the same read that lost its cold mirror', async () => {
  const { runtime } = await coldRuntime({
    supportsVisibleProjectionSnapshot: () => true,
    serializeProviderBuffer: async (_id, options) =>
      options?.visibleProjection
        ? {
            ...grid,
            data: '',
            seq: 3,
            source: 'headless',
            visibleProjection: { lines: ['provider'] }
          }
        : null
  })
  vi.doMock('../../../daemon/emulation/headless-emulator', () => {
    throw new Error('unavailable chunk')
  })
  runtime.onPtyData('p', 'abc', 1)
  expect((await runtime.visible('p'))?.lines).toEqual(['provider'])
})

it('recovers reads in progress when more bytes follow a cold queue overflow', async () => {
  const { runtime } = await coldRuntime({
    supportsVisibleProjectionSnapshot: () => true,
    serializeProviderBuffer: async () => ({
      ...grid,
      data: 'complete',
      seq: 8194,
      source: 'headless',
      visibleProjection: { lines: ['complete'] }
    })
  })
  runtime.onPtyData('p', 'x', 1)
  const visible = runtime.visible('p')
  const snapshot = runtime.serializeTerminalBuffer('p')
  for (let i = 2; i <= 8194; i++) {
    runtime.onPtyData('p', 'x', i)
  }
  expect((await visible)?.lines).toEqual(['complete'])
  expect((await snapshot)?.data).toBe('complete')
})

it('keeps a failed ANSI projection unknown until a later read can parse it', async () => {
  const { runtime, loader } = await coldRuntime({
    serializeProviderBuffer: async () => ({
      ...grid,
      data: 'retained',
      alternateScreen: false,
      seq: 3,
      source: 'headless'
    })
  })
  vi.doMock('../../../daemon/emulation/headless-emulator', () => {
    throw new Error('unavailable chunk')
  })
  runtime.synchronizePtyOutputSequenceFromProvider('p', { value: 3, generation: 'continued' })
  expect(await runtime.visible('p')).toBeNull()
  vi.doUnmock('../../../daemon/emulation/headless-emulator')
  await loader.loadHeadlessEmulator()
  expect((await runtime.visible('p'))?.lines).toContain('retained')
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
