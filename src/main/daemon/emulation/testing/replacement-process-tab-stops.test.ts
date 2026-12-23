import '../xterm-env-polyfill'
import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../headless-emulator'
import { coldRestorePayloadFromInfo } from '../../history/restoration/cold-restore-payload-cache'
import { resolveHistorySeedSegments } from '../../history/seed-transfer/terminal-history-seed-segments'

// Clear every stop, then set one every 4 columns, as `tabs -4` does.
const TABS_EVERY_4 = `\x1b[3g${[1, 5, 9, 13, 17, 21, 25, 29, 33, 37]
  .map((col) => `\x1b[1;${col}H\x1bH`)
  .join('')}`

function snapshotOf(cols: number, output: string): ReturnType<HeadlessEmulator['getSnapshot']> {
  const source = new HeadlessEmulator({ cols, rows: 5 })
  try {
    source.writeSync(output)
    return source.getSnapshot()
  } finally {
    source.dispose()
  }
}

/** The row a new process prints after the restored bytes. */
function rowPrintedAfter(cols: number, restored: string, output: string): string | undefined {
  const target = new HeadlessEmulator({ cols, rows: 5 })
  try {
    target.writeSync(`${restored}\r\n${output}`)
    return target.getVisibleLines().findLast((line) => line !== '')
  } finally {
    target.dispose()
  }
}

it('gives a replacement shell default tab stops after custom ones', () => {
  const info = { ...snapshotOf(40, `${TABS_EVERY_4}\x1b[2;1H$ `), cwd: '/fixture' }
  const pane = coldRestorePayloadFromInfo(info)?.scrollback ?? ''
  const session = resolveHistorySeedSegments(info, { cols: 40, rows: 5 }, false)?.join('') ?? ''

  expect(pane).not.toBe('')
  expect(session).not.toBe('')
  for (const restored of [pane, session]) {
    expect(rowPrintedAfter(40, restored, 'a\tb\tc')).toBe('a       b       c')
  }
})

it('gives a session wider than its history seed tab stops across its whole width', () => {
  const { snapshotAnsi, cols, rows } = snapshotOf(80, '$ ')
  const segments = resolveHistorySeedSegments(
    null,
    { historySeed: { data: snapshotAnsi, cols, rows }, isNewSession: true, cols: 120, rows: 5 },
    false
  )

  expect(rowPrintedAfter(120, segments?.join('') ?? '', `${'\t'.repeat(14)}x`)).toBe(
    `${' '.repeat(112)}x`
  )
})
