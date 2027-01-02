import { expect, it } from 'vitest'
import { EMPTY_TAIL_LINE_RING } from '../output/tail/terminal-line-ring'
import { readGjcLaunchScreen } from './gjc-launch-screen'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type { TuiIdleEvidenceSource } from './tui-idle-evidence-source'

const COMPOSER = ['│ >', '│ Type your message... │', '╰───╯']

function pty(tailPartialLine: string): RuntimePtyWorktreeRecord {
  const record = {
    ptyId: 'pty-gjc',
    launchAgent: 'gajae-code',
    connected: true,
    lastAgentStatus: 'idle',
    lastOscTitleEpochMs: 1,
    lastOscTitleAt: 1,
    tailBuffer: EMPTY_TAIL_LINE_RING,
    tailPartialLine,
    tailPreview: null,
    commandPaint: {
      gjcScreenRevision: 1,
      hasPainted: () => true,
      hasQuietGjcScreen: () => true,
      isCurrentStatus: () => true,
      isRetired: () => false
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the screen reader reads only the stubbed paint, tail and cursor fields.
  return record as never as RuntimePtyWorktreeRecord
}

function source(lines: readonly string[]): TuiIdleEvidenceSource {
  return {
    quiescenceMs: 100,
    getAdoptedPtyIdleStatus: () => null,
    getPaneAgent: () => 'gajae-code',
    getFirstPartyAgentStatus: () => null,
    readScreenLines: () => lines,
    readRuledScreen: () => ({ lines, alternateScreen: false }),
    readCaughtUpRuledScreen: () => ({ lines, alternateScreen: false }),
    readCursorLineContext: (_ptyId, _rowsAroundCursor) => ({
      beforeCursor: '│ >',
      afterCursor: '',
      rawAfterCursor: ' Type your message... │',
      rows: [COMPOSER[1]!],
      typedRows: [],
      promptGlyphBoldRows: [],
      rowsBelow: [],
      typedRowsBelow: [],
      cursorHidden: false,
      cursorViewportRow: 0
    })
  }
}

it('clears a historical dismissed trust dialog when the live viewport shows the empty composer', () => {
  expect(readGjcLaunchScreen(source(COMPOSER), pty('Do you trust this folder?'))).toBe('ready')
})

it('keeps a tail trust dialog while the live viewport is not the empty composer', () => {
  expect(
    readGjcLaunchScreen(
      source(['│ >', '│ Type your message... │']),
      pty('Do you trust this folder?')
    )
  ).toBe('agent-trust-workspace')
})
