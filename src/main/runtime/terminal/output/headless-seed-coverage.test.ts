import { expect, it } from 'vitest'
import { coldRuntime, firstPhoneScreen, grid, osc7 } from './headless-emulator-gate.test-fixture'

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
  await runtime.handleMobileSubscribe('p', 'phone', grid)
  await exit
  const screen = await phone
  expect(screen).toContain('OLD')
  expect(screen).not.toContain('NEW')
  expect(runtime.isMobileSubscriberActive('p')).toBe(true)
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
  let generation = 1
  let frame: { data: string; seq?: number } = { data: 'history\r\nabc' }
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    getRendererSerializerGeneration: () => generation,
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
  expect(await runtime.screen('p')).toEqual(['abcdefghi'])
  frame = { data: 'history\r\nabcdefghi', seq: 9 }
  generation++
  runtime.onPtyData('p', '!', 4)
  expect(await runtime.screen('p')).toEqual(['history', 'abcdefghi!'])
  expect((await runtime.serializeMainTerminalBuffer('p'))?.seq).toBe(10)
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

it('retains a caught-up live screen for recovery and Claude Enter when only history is unproven', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, data: 'prior' }),
    getForegroundProcess: async () => 'claude'
  })
  runtime.registerAgent('p')
  runtime.onPtyData('p', 'NEW', 1)
  await runtime['preparePtyScreenBeforeEnter']('p', { deferred: true })
  const desktop = await runtime.serializeHiddenOutputRecoveryBuffer('p', { scrollbackRows: 100 })
  expect(desktop).toMatchObject({
    seq: 3,
    source: 'headless',
    data: expect.stringContaining('NEW')
  })
  expect(runtime['isPtyBlockedForMailDelivery']('p')).toBe(false)
  expect(runtime['verifyDeferredMailPointerInComposer']('p', 'notice')).toBe('matched')
})

it('keeps the parser tail in an equal-sequence renderer retry and its next live write', async () => {
  let seq: number | undefined
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, data: 'abc', seq })
  })
  runtime.onPtyData('p', 'abc\x1b[', 1)
  await runtime.screen('p')
  seq = 5
  await runtime.maybeHydrateHeadlessFromRenderer('p')
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({
    seq: 5,
    pendingEscapeTailAnsi: '\x1b['
  })
  runtime.onPtyData('p', '31mRED', 2)
  expect(await runtime.screen('p')).toEqual(['abcRED'])
})

it('keeps a wide alternate image at the renderer grid until the PTY has a size', async () => {
  const { runtime } = await coldRuntime({
    getSize: () => null,
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ cols: 132, rows: 44, data: '\x1b[?1049h\x1b[1;100HX' })
  })
  await runtime.maybeHydrateHeadlessFromRenderer('p')
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({ cols: 132, rows: 44 })
  expect(await runtime.screen('p')).toEqual(['X'.padStart(100)])
})

it('rejects a renderer from an exited process that leads the reused PTY', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    getRendererSerializerGeneration: () => 1,
    serializeBuffer: async () => ({ ...grid, data: 'OLD', seq: 100 })
  })
  runtime.onPtyData('p', 'x'.repeat(100), 1)
  await runtime.screen('p')
  await runtime.onPtyExit('p', 0)
  runtime.onPtyData('p', 'NEW', 2)
  runtime.onPtyData('p', '!', 3)
  expect(await runtime.screen('p')).toEqual(['NEW!'])
  expect(await firstPhoneScreen(runtime)).toContain('NEW!')
})

it('rejects a capture that changed serializer generation while the renderer answered', async () => {
  let generation = 1
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    getRendererSerializerGeneration: () => generation,
    serializeBuffer: async () => {
      generation++
      return { ...grid, data: 'OLD', seq: 3 }
    }
  })
  runtime.onPtyData('p', 'NEW', 1)
  expect(await runtime.screen('p')).toEqual(['NEW'])
})

it('keeps current history and phone output over stale and empty renderer answers', async () => {
  let frame: { data: string; seq?: number } = { data: 'old' }
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, ...frame })
  })
  runtime.onPtyData('p', 'oldNEW', 1)
  await runtime.screen('p')
  frame = { data: 'old', seq: 3 }
  const history = await runtime.serializeAuthoritativeTerminalBuffer('p', { scrollbackRows: 100 })
  expect(history?.data).toContain('oldNEW')
  frame = { data: '', seq: 6 }
  expect(await firstPhoneScreen(runtime)).toContain('oldNEW')
})

it('carries the live parser state and Kitty mode through a phone recovery seed', async () => {
  let reads = 0
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () =>
      ++reads <= 2 ? null : { ...grid, data: 'abc', seq: 5, kittyKeyboardFlags: 3 }
  })
  runtime.onPtyData('p', 'abc\x1b[', 1)
  await runtime.screen('p')
  expect(await firstPhoneScreen(runtime)).toBe('abc\x1b[')
  runtime.onPtyData('p', '31mRED', 2)
  expect(await runtime.screen('p')).toEqual(['abcRED'])
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({ kittyKeyboardFlags: 3 })
})

it('recovers unsequenced history once when its final lines match the complete live stream', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, data: 'HISTORY\r\nabc' })
  })
  runtime.onPtyData('p', 'abc', 1)
  await runtime.screen('p')
  expect(await firstPhoneScreen(runtime)).toContain('HISTORY\r\nabc')
  runtime.onPtyData('p', '!', 2)
  expect(await runtime.screen('p')).toEqual(['HISTORY', 'abc!'])
})
