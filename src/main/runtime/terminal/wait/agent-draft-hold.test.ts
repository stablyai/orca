import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { PtyShellOwnershipMirror } from '../query/pty-shell-ownership-mirror'
import { KittyPlaceholderImages } from '../../../daemon/emulation/kitty-placeholder-images'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { evaluatePtyDeliveryHold } from './terminal-delivery-hold'

const capture = (name: string): string =>
  readFileSync(join(__dirname, '../../__fixtures__', `${name}.txt`), 'utf8')

const RULE = '─'.repeat(100)
const OWN_BOX_EMPTY = `answer\r\n${RULE}\r\n\r\n${RULE}\r\n~/repo\x1b[3;1H`
const OWN_BOX_DRAFT = `answer\r\n${RULE}\r\n/tmp/pasted.png\r\n${RULE}\r\n~/repo\x1b[3;16H`
const OWN_BOX_TABLE_DRAFT = `answer\r\n${RULE}\r\n| a | b |\r\n| 1 | 2 |\r\n${RULE}\r\n~/repo\x1b[4;10H`
const ROUNDED_BOX_DRAFT = `answer\r\n╭${'─'.repeat(98)}╮\r\n│ half typed\r\n╰${'─'.repeat(98)}╯\x1b[3;13H`
const RAIL_EMPTY = capture('pi-1-6-zentui-0-33-composer-empty')
const RAIL_DRAFT = capture('pi-1-6-zentui-0-33-composer-draft')

const CURSOR_IDLE = capture('cursor-2026-12-10-composer-idle')
const CURSOR_CHIP = CURSOR_IDLE + capture('cursor-2026-12-10-composer-held-paste')
const CURSOR_DRAFT = CURSOR_CHIP.replace(
  '\x1b[2m\x1b[36m[Pasted text #1 +60 lines]\x1b[39m\x1b[22m',
  'do not deploy unless'
)
const CURSOR_BUSY = CURSOR_IDLE.replace(
  `P\x1b[27m\x1b[2mlan, search, build anything\x1b[22m${' '.repeat(20)}`,
  'A\x1b[27m\x1b[2mdd a follow-up\x1b[22m   \x1b[2mctrl+c to stop\x1b[22m'
)
// As NO_COLOR paints it.
const withoutDim = (screen: string): string => screen.replaceAll('\x1b[2m', '')

const TYPED_AT = 10_000
const AFTER_CAP = TYPED_AT + 11 * 60_000

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }))
afterEach(() => vi.useRealTimers())

async function hold(
  screen: string,
  reportedDraft: boolean | undefined,
  now = TYPED_AT + 5_000,
  agent: TerminalAgent = 'pi'
) {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 30 })
  await emulator.write(screen)
  const facts = new TerminalRunFactsRegister()
  facts.recordInput('pty-1', 'driving', 'x', TYPED_AT)
  vi.setSystemTime(now)
  return evaluatePtyDeliveryHold({
    ptyId: 'pty-1',
    facts,
    outputAt: TYPED_AT + 1_000,
    providerReadsComposer: () => false,
    state: {
      emulator,
      placeholderImages: KittyPlaceholderImages.of(emulator),
      outputSequence: 0,
      writeChain: Promise.resolve(),
      ownership: new PtyShellOwnershipMirror(async () => false)
    },
    hydrationPending: false,
    agent,
    reportedDraft
  })
}

it('holds mail for a draft in a box an extension draws, unless Pi reports it empty (#47852)', async () => {
  expect(await hold(ROUNDED_BOX_DRAFT, undefined)).toBe('draft')
  expect(await hold(ROUNDED_BOX_DRAFT, true)).toBe('draft')
  expect(await hold(ROUNDED_BOX_DRAFT, false)).toBe(null)
  expect(await hold(RAIL_DRAFT, true)).toBe('draft')
})

it("delivers mail past an extension's own rows once Pi reports an empty box", async () => {
  expect(await hold(RAIL_EMPTY, undefined)).toBe('draft')
  expect(await hold(RAIL_EMPTY, false)).toBe(null)
})

it.each([OWN_BOX_DRAFT, OWN_BOX_TABLE_DRAFT, RAIL_DRAFT])(
  'still holds for text on screen, past the cap or after an earlier empty report',
  async (screen) => {
    expect(await hold(screen, true, AFTER_CAP)).toBe('draft')
    expect(await hold(screen, false)).toBe('draft')
  }
)

it('lets a stale draft report hold no longer than the cap only when the box reads empty', async () => {
  expect(await hold(OWN_BOX_EMPTY, true, AFTER_CAP)).toBe(null)
  expect(await hold(ROUNDED_BOX_DRAFT, true, AFTER_CAP)).toBe('draft')
})

it.each([CURSOR_DRAFT, CURSOR_CHIP, withoutDim(CURSOR_DRAFT)])(
  'holds mail for a draft a person left in Cursor past the ten-minute cap',
  async (screen) => {
    expect(await hold(screen, undefined, undefined, 'cursor')).toBe('draft')
    expect(await hold(screen, undefined, AFTER_CAP, 'cursor')).toBe('draft')
  }
)

it.each([CURSOR_IDLE, CURSOR_BUSY, withoutDim(CURSOR_IDLE), withoutDim(CURSOR_BUSY)])(
  "delivers mail past Cursor's empty prompt",
  async (screen) => {
    expect(await hold(screen, undefined, undefined, 'cursor')).toBe(null)
  }
)
