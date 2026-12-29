import { expect, it, onTestFinished, vi } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalVisibleLines } from '../../../daemon/emulation/terminal-screen-projection'
import { providerVisibleScreenHasComposerDraft } from '../input/agent-composer-draft-reader'
import { providerScreenHoldsUnsentText } from '../input/agent-composer-unsent-text'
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

function providerHold(screen: { lines: string[]; draft?: string; composerDraft?: string }) {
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

it('keeps the light-theme Claude queue hint in the painted composer only', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: 10_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const hint = 'Press up to edit queued messages'
  const grey = '\x1b[38;2;95;95;95m'
  const caret = '\x1b[7mP\x1b[27m'
  const project = (body: string, prefix = '', cursor = '\x1b[?25l') =>
    projectVisible(
      `${cursor}${FRAME}\r\n${grey}❯\u00a0\x1b[39m${prefix}\x1b7${body}\x1b[0m\r\n${FRAME}\x1b8`
    )
  const painted = `${caret}${grey}ress up to edit queued messages`
  for (const projection of [
    await project(painted),
    await project(`${grey}${hint}`, '', '\x1b[?25h')
  ]) {
    expect(projection.draft).toBeUndefined()
    expect(projection.composerDraft).toBe(hint)
    expect(providerHold(projection)).toBeNull()
  }

  // Home puts the same inverse caret on a typed P, but leaves the rest in the default color.
  const typed = await project(`${caret}ress up to edit queued messages`)
  expect(typed.draft).toBe(hint)
  expect(providerHold(typed)).toBe('draft')
  expect(providerHold({ lines: [], draft: hint })).toBe('draft')
  expect(providerHold({ lines: [], composerDraft: 'unknown' })).toBe('draft')
  expect((await project(`${grey}Press up to edit \x1b[39mqueued messages`)).draft).toBe(hint)
  expect((await project(`${grey}my own message`)).draft).toBe('my own message')
  expect((await project(painted, 'keep ')).draft).toBe(`keep ${hint}`)
  expect((await project(`${painted}\r\n  second line`)).draft).toBe(`${hint}\nsecond line`)
})
