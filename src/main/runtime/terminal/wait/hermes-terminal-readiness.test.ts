import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { projectTerminalRows } from '../../../daemon/emulation/terminal-screen-projection'
import { createPtyRecord } from '../../agent-senders/agent-sender-associations-test-fixture'
import { rankTerminalDeliveryRefusal } from './terminal-delivery-refusal'
import type { TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const READY = ' ─ ready │ Hermes'
const TYPED = ' ❯ Check the result  ⇥ Tab'
const HINT = ' ❯ \x1b[97;48;5;244mC\x1b[0;38;5;244mheck the result  ⇥ Tab\x1b[0m'

async function refusal(rows: string[], caughtUp = true) {
  const emulator = new HeadlessEmulator({ cols: 80, rows: 10 })
  try {
    await emulator.write(`\x1b[?25l${rows.join('\r\n')}`)
    const screen = {
      ...projectTerminalRows(emulator.getVisibleRows()),
      alternateScreen: emulator.isAlternateScreen
    }
    const source: TuiIdleEvidenceSource = {
      quiescenceMs: 3000,
      getPaneAgent: () => 'hermes',
      getAdoptedPtyIdleStatus: () => null,
      getFirstPartyAgentStatus: () => null,
      readScreenLines: () => null,
      readRuledScreen: () => screen,
      readCaughtUpRuledScreen: () => (caughtUp ? screen : null),
      readPlaceholderPrefix: (_, fromBottom, line) =>
        emulator.readPlaceholderPrefix(fromBottom, line)
    }
    return rankTerminalDeliveryRefusal(
      source,
      createPtyRecord('pty', 'repo::/wt', null),
      true,
      'hermes'
    )
  } finally {
    emulator.dispose()
  }
}

// #95006: a false ready would press Enter on the person's draft along with the worker mail.
it('delivers over a Hermes suggestion but holds an identical draft or an ambiguous screen', async () => {
  expect(await refusal([READY, HINT])).toBeNull()
  expect(
    await refusal([
      ' demo ❯ \x1b[97;48;2;80;90;100m界\x1b[0;38;2;80;90;100m面  ⇥ Tab\x1b[0m',
      READY
    ])
  ).toBeNull()

  const held = { kind: 'unsettled' }
  expect(await refusal([READY, TYPED])).toEqual(held)
  expect(await refusal([READY, `${HINT}\x1b[?25h`])).toEqual(held)
  expect(await refusal([TYPED.replace('C', '\x1b[7mC\x1b[27m'), READY])).toEqual(held)
  expect(await refusal([READY, HINT.replace('  ⇥', '\x1b[7m  \x1b[27m⇥')])).toEqual(held)
  expect(await refusal([READY, HINT.replace('38;5;244', '38;5;245')])).toEqual(held)
  expect(await refusal([READY, HINT], false)).toEqual(held)
  expect(await refusal([' ─ working │ Hermes', HINT])).toEqual(held)
  expect(await refusal([READY, HINT, 'Approve this command?'])).toEqual(held)
})
