import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  TerminalStreamOpcode
} from '../../../../shared/terminal/stream/terminal-stream-protocol'
import { runTerminalBinarySubscription } from '../../rpc/methods/terminal/terminal-subscribe-binary'
import { registerTerminalSubscription } from '../../rpc/methods/terminal/terminal-subscription-registration'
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

    registerAgent(id: string, agent: 'claude' | 'antigravity' = 'claude') {
      this.registerPty(id, 'test-workspace')
      const pty = this.ptysById.get(id)!
      pty.launchAgent = agent
      return this.issuePtyHandle(pty)
    }

    visible(id: string) {
      return this.readVisibleTerminalState(id)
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

async function firstPhoneScreen(runtime: Awaited<ReturnType<typeof coldRuntime>>['runtime']) {
  const registration = registerTerminalSubscription({
    runtime,
    subscriptionId: 'phone',
    connectionId: 'connection',
    requestId: 'request',
    requestSignal: undefined,
    emit: () => {}
  })
  registration.releaseOnPtyExit('p')
  let output = ''
  await runTerminalBinarySubscription({
    runtime,
    registration,
    params: { terminal: 'terminal', viewport: grid },
    sendBinary(bytes) {
      const frame = decodeTerminalStreamFrame(bytes)
      if (
        frame?.opcode === TerminalStreamOpcode.SnapshotChunk ||
        frame?.opcode === TerminalStreamOpcode.Output
      ) {
        output += decodeTerminalStreamText(frame.payload)
      }
    },
    registerBinaryStreamHandler: undefined,
    emit: () => {},
    ptyId: 'p',
    clientId: 'phone',
    viewer: { deviceId: undefined, followsHostRespawn: false },
    pairedDeviceId: undefined,
    isMobile: true,
    supportsDesktopViewportClaims: false,
    supportsWriteUnavailable: false,
    missingHeadlessStateBeforeMobileFit: !runtime.hasHeadlessTerminalState('p'),
    rendererMountRequestedBeforePty: false,
    serializerGenerationBeforeMobileFit: 0,
    onEstablished: () => queueMicrotask(registration.release)
  })
  return output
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

it('cuts live output inside a chunk and restores the unfinished escape at the cut', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async (id) => ({ ...grid, data: 'abc', seq: id === 'plain' ? 3 : 5 })
  })
  runtime.onPtyData('plain', 'abcdef', 1)
  runtime.onPtyData('escape', 'abc\x1b[31mdef', 1)
  expect(await runtime.screen('plain')).toEqual(['abcdef'])
  expect(await runtime.screen('escape')).toEqual(['abcdef'])
  expect((await runtime.serializeMainTerminalBuffer('plain'))?.seq).toBe(6)
})

it('keeps renderer history recoverable after unsequenced hydration overlaps live bytes', async () => {
  let seq: number | undefined
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, data: 'history\r\nabc', seq })
  })
  runtime.onPtyData('p', 'abc', 1)
  const first = runtime.serializeTerminalBuffer('p', { scrollbackRows: 20 })
  expect(await runtime.screen('p')).toEqual(['abc'])
  expect((await first)?.data).toBe('history\r\nabc')
  seq = 3
  const phone = firstPhoneScreen(runtime)
  runtime.onPtyData('p', 'def', 2)
  expect((await phone).match(/abc|def/g)).toEqual(['abc', 'def'])
  expect(await runtime.screen('p')).toEqual(['history', 'abcdef'])
})

it('keeps the old phone publication on its own screen through exit and reuse during fit', async () => {
  const { runtime } = await coldRuntime()
  runtime.onPtyData('p', 'OLD', 1)
  const phone = firstPhoneScreen(runtime)
  const exit = runtime.onPtyExit('p', 0)
  runtime.onPtyData('p', 'NEW', 2)
  await exit
  const screen = await phone
  expect(screen).toContain('OLD')
  expect(screen).not.toContain('NEW')
  expect(await runtime.screen('p')).toEqual(['NEW'])
})

it('publishes overlapping unsequenced renderer and live output only once', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, data: 'history\r\nabc' })
  })
  const phone = firstPhoneScreen(runtime)
  runtime.onPtyData('p', 'abc', 1)
  expect((await phone).match(/abc/g)).toEqual(['abc'])
})

it('keeps live output through a stale retry, then recovers on a covering renderer frame', async () => {
  let frame: { data: string; seq?: number } = { data: 'history\r\nabc' }
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, ...frame })
  })
  runtime.onPtyData('p', 'abc', 1)
  runtime.onPtyData('p', 'def', 2)
  expect(await runtime.screen('p')).toEqual(['abcdef'])
  frame.seq = 3
  await runtime.maybeHydrateHeadlessFromRenderer('p')
  expect(await runtime.screen('p')).toEqual(['abcdef'])
  frame = { data: 'history\r\nabcdef', seq: 6 }
  runtime.onPtyData('p', 'ghi', 3)
  expect(await runtime.screen('p')).toEqual(['history', 'abcdefghi'])
  expect((await runtime.serializeMainTerminalBuffer('p'))?.seq).toBe(9)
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

it('replays only live bytes beyond the translated WSL provider snapshot', async () => {
  let registered = false
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => registered,
    serializeBuffer: async () => ({ ...grid, data: 'partial', seq: 6 }),
    serializeProviderBuffer: async () => ({
      ...grid,
      data: 'abcdef',
      seq: 6,
      source: 'headless',
      cwd: 'provider-cwd'
    })
  })
  runtime.onPtyData('p', 'old', 1)
  runtime.synchronizePtyOutputSequenceFromProvider('p', { value: 0, generation: 'reset' }, 3)
  runtime.onPtyData('p', 'abc', 2)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  registered = true
  runtime.onPtyData('p', 'def', 3)
  runtime.onPtyData('p', 'ghi', 4)
  expect(await runtime.screen('p')).toEqual(['abcdefghi'])
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({
    seq: 12,
    cwd: 'provider-cwd'
  })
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
