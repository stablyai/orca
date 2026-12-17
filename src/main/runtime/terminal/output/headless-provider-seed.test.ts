import {
  markHiddenRendererPty,
  unmarkHiddenRendererPty
} from '../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import type { PtyProviderBufferSnapshot } from '../../../providers/pty/provider-contract'
import { expect, it } from 'vitest'
import { coldRuntime, firstPhoneScreen, grid, osc7 } from './headless-emulator-gate.test-fixture'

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
      seq: osc7('/home/x').length + 3,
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

it('keeps a shared provider image valid across same-process mirror replacement', async () => {
  const pending = Promise.withResolvers<PtyProviderBufferSnapshot>()
  const started = Promise.withResolvers<void>()
  const { runtime } = await coldRuntime({
    canProvideAuthoritativeBufferSnapshot: () => true,
    serializeProviderBuffer: async () => {
      started.resolve()
      return pending.promise
    }
  })
  runtime.onPtyData('p', 'old', 1)
  await runtime.screen('p')
  const phone = firstPhoneScreen(runtime)
  await started.promise
  const desktop = runtime.serializeHiddenOutputRecoveryBuffer('p', { scrollbackRows: 100 })
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  runtime.onPtyData('p', 'new', 2)
  pending.resolve({ ...grid, data: 'oldnew', source: 'headless', seq: 6 })
  expect(await phone).toBe('oldnew')
  expect(await desktop).toMatchObject({ data: 'oldnew', seq: 6 })
  expect(await runtime.screen('p')).toEqual(['oldnew'])
})

it('does not let a pending pre-attach renderer seed vouch for a rebased stream', async () => {
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => true,
    serializeBuffer: async () => ({ ...grid, data: 'abc', seq: 3 }),
    serializeProviderBuffer: async () => ({
      ...grid,
      data: 'HISTORY\r\nabc',
      source: 'headless',
      seq: 103
    })
  })
  runtime.onPtyData('p', 'abc', 1)
  runtime.synchronizePtyOutputSequenceFromProvider('p', { value: 100, generation: 'continued' }, 0)
  expect(await runtime.serializeTerminalBuffer('p')).toMatchObject({
    data: 'HISTORY\r\nabc',
    seq: 103
  })
})

it('recaptures a WSL seed older than the last byte on the discarded mirror', async () => {
  const pending = Promise.withResolvers<PtyProviderBufferSnapshot>()
  let shared = true
  const { runtime } = await coldRuntime({
    serializeProviderBuffer: async () =>
      shared
        ? pending.promise
        : {
            ...grid,
            data: 'abcdef',
            seq: 6,
            source: 'headless'
          }
  })
  runtime.onPtyData('p', 'abc', 1)
  await runtime.screen('p')
  const old = runtime.serializeAuthoritativeTerminalBuffer('p')
  runtime.onPtyData('p', 'def', 2)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  runtime.onPtyData('p', 'ghi', 3)
  shared = false
  pending.resolve({ ...grid, data: 'abc', seq: 3, source: 'headless' })
  await old
  expect(await runtime.screen('p')).toEqual(['abcdefghi'])
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({ seq: 9 })
})

it('paints a provider image taken after a queued resize on its own grid', async () => {
  let size = grid
  const { runtime } = await coldRuntime({
    getSize: () => size,
    serializeProviderBuffer: async () => ({
      ...size,
      data: '\x1b[?1049h\x1b[1;100HX',
      source: 'headless',
      seq: 3
    })
  })
  runtime.onPtyData('p', 'old', 1)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  size = { cols: 132, rows: 44 }
  runtime.resizeHeadlessTerminalToPtyGrid('p', 132, 44)
  expect(await runtime.screen('p')).toEqual(['X'.padStart(100)])
})

it('keeps a normal-screen trust question authoritative after losing a cold WSL prefix', async () => {
  const data =
    'Do you trust this folder?\r\n\r\n❯ 1. Yes, I trust this folder\r\n  2. Cancel\r\n\r\nEnter to select · ↑/↓ to navigate · Esc to cancel\r\n'
  const { runtime } = await coldRuntime({
    getForegroundProcess: async () => 'claude',
    serializeProviderBuffer: async () => ({
      ...grid,
      data,
      alternateScreen: false,
      source: 'headless',
      seq: 8196
    })
  })
  const handle = runtime.registerAgent('p')
  runtime.onPtyData('p', 'old', 1)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  for (let i = 2; i <= 8194; i++) {
    runtime.onPtyData('p', i === 8194 ? 'x' : ' ', i)
  }
  expect(await runtime.screen('p')).toEqual(['x'])
  expect((await runtime.serializeTerminalBuffer('p'))?.data).toBe(data)
  expect(await runtime.getTerminalInteractiveWait(handle)).toMatchObject({
    source: 'prompt-text',
    reason: 'agent-trust-workspace'
  })
})

it('keeps readers that joined a provider capture late at their own live boundary', async () => {
  const image = Promise.withResolvers<PtyProviderBufferSnapshot>()
  const { runtime } = await coldRuntime({
    canProvideAuthoritativeBufferSnapshot: () => true,
    serializeProviderBuffer: () => image.promise
  })
  runtime.onPtyData('p', 'old', 1)
  await runtime.screen('p')
  const early = runtime.serializeAuthoritativeTerminalBuffer('p', { scrollbackRows: 5000 })
  runtime.onPtyData('p', 'NEW', 2)
  const phone = firstPhoneScreen(runtime)
  const desktop = runtime.serializeHiddenOutputRecoveryBuffer('p', { scrollbackRows: 100 })
  image.resolve({ ...grid, data: 'old', source: 'headless', seq: 3 })
  expect((await early)?.data).toBe('old')
  expect(await phone).toContain('oldNEW')
  expect(await desktop).toMatchObject({ seq: 6, data: expect.stringContaining('oldNEW') })
})

it('restores the correction grid after parsing an older image at the same sequence', async () => {
  let size = grid
  const image = Promise.withResolvers<PtyProviderBufferSnapshot>()
  const { runtime } = await coldRuntime({
    getSize: () => size,
    serializeProviderBuffer: () => image.promise
  })
  runtime.onPtyData('p', 'old', 1)
  await runtime.screen('p')
  const capture = runtime.serializeAuthoritativeTerminalBuffer('p')
  size = { cols: 132, rows: 44 }
  runtime.resizeHeadlessTerminalToPtyGrid('p', 132, 44)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  runtime.onPtyData('p', '\x1b[1;100HX', 2)
  image.resolve({ ...grid, data: '\x1b[?1049h', source: 'headless', seq: 3 })
  await capture
  expect(await runtime.screen('p')).toEqual(['X'.padStart(100)])
})

it('recovers from a failed WSL correction on the first new renderer registration', async () => {
  let generation = 0
  const { runtime } = await coldRuntime({
    hasRendererSerializer: () => generation > 0,
    getRendererSerializerGeneration: () => generation,
    serializeBuffer: async () => ({ ...grid, data: 'old', seq: 3 }),
    serializeProviderBuffer: async () => null
  })
  runtime.onPtyData('p', 'old', 1)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  await runtime.screen('p')
  generation++
  runtime.onPtyData('p', 'NEW', 2)
  expect(await runtime.screen('p')).toEqual(['oldNEW'])
})

it('answers the owned query once when a WSL seed covers its completion and Kitty mode', async () => {
  const replies: string[] = []
  const { runtime } = await coldRuntime({
    write: (_pty, data) => {
      replies.push(data)
      return true
    },
    serializeProviderBuffer: async () => ({
      ...grid,
      data: 'abc',
      source: 'headless',
      seq: 12,
      kittyKeyboardFlags: 3
    })
  })
  runtime.onPtyData('p', 'abc', 1)
  runtime.preparePtyExecutionContext('p', 'Ubuntu')
  markHiddenRendererPty('p')
  try {
    runtime.onPtyData('p', '\x1b[>3u\x1b[6', 2)
    runtime.onPtyData('p', 'n!', 3)
  } finally {
    unmarkHiddenRendererPty('p')
  }
  expect(await runtime.screen('p')).toEqual(['abc!'])
  expect(replies).toEqual(['\x1b[1;4R'])
  expect(await runtime.serializeMainTerminalBuffer('p')).toMatchObject({ kittyKeyboardFlags: 3 })
})
