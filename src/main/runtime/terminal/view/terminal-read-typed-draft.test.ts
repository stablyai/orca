import { expect, it, onTestFinished, vi } from 'vitest'
import type { RuntimeTerminalProjection } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import {
  projectTerminalTailLines,
  projectTerminalVisibleLines
} from '../../../daemon/emulation/terminal-screen-projection'
import { providerVisibleScreenHasComposerDraft } from '../input/agent-composer-draft-reader'
import {
  agentComposerHoldsUnsentText,
  providerScreenHoldsUnsentText
} from '../input/agent-composer-unsent-text'
import { TerminalRunFactsRegister } from '../lifecycle/terminal-run-facts'
import { evaluatePtyDeliveryHold } from '../wait/terminal-delivery-hold'

const FRAME = '─'.repeat(80)

async function projectVisible(data: string) {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 8 })
  try {
    await emulator.write(data)
    return projectTerminalVisibleLines(emulator)
  } finally {
    emulator.dispose()
  }
}

it('omits a dim prompt suggestion that the user has not typed', async () => {
  const projection = await projectVisible(
    `${FRAME}\r\n❯ \x1b[2mproceed with the release\r\n  and close the pull request\x1b[22m\x1b[1A\x1b[3G`
  )
  expect(projection.draft).toBeUndefined()
  expect(projection.lines.join('\n')).not.toContain('proceed with the release')
})

it('keeps typed text when the caret sits on a dim completion', async () => {
  const projection = await projectVisible(
    `\x1b[?25l${FRAME}\r\n❯ /mo\x1b7\x1b[7md\x1b[27m\x1b[2mel\x1b[22m\r\n${FRAME}\x1b8`
  )
  expect(projection.draft).toBe('/mo')
})

function providerHold(screen: RuntimeTerminalProjection) {
  const facts = new TerminalRunFactsRegister()
  facts.recordInput('pty', 'driving', 'x', 5000)
  return evaluatePtyDeliveryHold({
    ptyId: 'pty',
    facts,
    state: null,
    hydrationPending: false,
    agent: 'claude',
    providerHasDraft: providerVisibleScreenHasComposerDraft(screen, 'claude', false, true),
    providerHoldsTypedText: () => providerScreenHoldsUnsentText(screen, 'claude', false) === true
  })
}

const QUEUE = 'Press up to edit queued messages'
const TRY = 'Try "fix lint errors"'
const GREY = '\x1b[38;2;95;95;95m'
const PALETTE = '\x1b[38;5;240m'

async function readClaude(body: string, prefix = '', cursor = '\x1b[?25l') {
  const emulator = new HeadlessEmulator({ cols: 100, rows: 28 })
  const rule = '─'.repeat(100)
  try {
    await emulator.write(
      `${cursor}${rule}\r\n${GREY}❯\u00a0\x1b[39m${prefix}\x1b7${body}\x1b[0m\r\n\x1b[38;5;245m${rule}\x1b8`
    )
    const visible = projectTerminalVisibleLines(emulator)
    const clipped = projectTerminalVisibleLines(emulator, { clipToGrid: true })
    const tail = projectTerminalTailLines(emulator, 28)
    return {
      painted: visible.composerDraft,
      drafts: [visible.draft, clipped.draft, tail.draft],
      unsent: agentComposerHoldsUnsentText(emulator.getCursorLineContext(), 'claude'),
      hold: providerHold(clipped)
    }
  } finally {
    emulator.dispose()
  }
}

function afterTyping() {
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
}

it('holds a possible first character under the caret even when the rest is dim', async () => {
  afterTyping()
  const painted = 'x more'
  const ambiguous = await readClaude('\x1b[7mx\x1b[27m\x1b[2m more')
  expect(ambiguous).toEqual({
    painted,
    drafts: [undefined, undefined, undefined],
    unsent: true,
    hold: 'draft'
  })
  expect(await readClaude('\x1b[2mx more')).toEqual({
    painted,
    drafts: [undefined, undefined, undefined],
    unsent: false,
    hold: null
  })
  // A split snapshot from an older daemon has already lost the cell styles.
  expect(providerHold({ lines: [FRAME, '❯', FRAME], composerDraft: painted })).toBe('draft')
})

it('caps a colorless Claude placeholder after user input but protects a literal one at Ctrl+A', async () => {
  afterTyping()
  const plain = await projectVisible(`\x1b[?25h${FRAME}\r\n❯ \x1b7${TRY}\r\n${FRAME}\x1b8`)
  expect(providerHold(plain)).toBe('draft')
  vi.setSystemTime(606_000)
  expect(providerHold(plain)).toBeNull()
  expect((await readClaude(TRY, '', '\x1b[?25h')).hold).toBe('draft')
})

it('omits Claude light-theme hints from typed reads and delivery holds', async () => {
  afterTyping()
  for (const [body, painted, cursor] of [
    [`\x1b[7mP\x1b[27m${GREY}ress up to edit queued messages`, QUEUE],
    // Linux, TERM=xterm-256color without COLORTERM, Claude Code 2.1.358.
    ['\x1b[7mP\x1b[27m\x1b[38;5;240mress up to edit queued messages', QUEUE],
    [`${GREY}${TRY}`, TRY, '\x1b[?25h'],
    [`\x1b[7mT\x1b[27m${PALETTE}ry "fix lint errors"`, TRY],
    [`${GREY}Review 修改`, 'Review 修改']
  ]) {
    expect(await readClaude(body, '', cursor)).toEqual({
      painted,
      drafts: [undefined, undefined, undefined],
      unsent: false,
      hold: null
    })
  }
})

it('protects typed text at Ctrl+A, including a literal placeholder and a colored command', async () => {
  afterTyping()
  const caret = '\x1b[7mT\x1b[27m'
  for (const [body, draft, prefix] of [
    ['\x1b[7mP\x1b[27mress up to edit queued messages', QUEUE],
    [`${caret}ry "fix lint errors"`, TRY],
    ['\x1b[7m/\x1b[27m\x1b[38;5;63mhelp', '/help'],
    [`${GREY}/review`, '/review'],
    [`${caret}\x1b[38;2;0;0;240mry "fix lint errors"`, TRY],
    [`${GREY}Try "修改\x1b[39m"`, 'Try "修改"'],
    [`${PALETTE}Try "\x1b[1mfix lint errors"`, TRY],
    [`${GREY}Try "\x1b[7mfix lint errors"`, TRY],
    [caret, 'T'],
    [`${GREY}${QUEUE}`, `keep ${QUEUE}`, 'keep '],
    [`${GREY}${QUEUE}\r\n  second line`, `${QUEUE}\nsecond line`]
  ]) {
    expect(await readClaude(body, prefix), body).toEqual({
      painted: draft,
      drafts: [draft, draft, draft],
      unsent: true,
      hold: 'draft'
    })
  }
  expect(providerHold({ lines: [], draft: QUEUE })).toBe('draft')
  expect(providerHold({ lines: [], composerDraft: 'unknown' })).toBe('draft')
})
