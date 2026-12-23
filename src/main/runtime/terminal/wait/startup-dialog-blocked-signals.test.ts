import { describe, expect, it } from 'vitest'
import { normalizeTerminalChunk } from '../output/terminal-ansi-normalization'
import { appendNormalizedToTailBuffer } from '../output/tail/terminal-tail-buffer'
import { EMPTY_TAIL_LINE_RING } from '../output/tail/terminal-line-ring'
import { detectTerminalWaitBlockedReason } from './terminal-wait-detection'
import { readTerminalWaitText } from './terminal-wait-tail-state'

// Vibe 3.2.8 update menu as a 40-column PTY receives it: ratatui moves the cursor over blank cells.
const VIBE_UPDATE_MENU_40_COLUMNS = [
  'G10xMTs/BxtbPzEwNDloG1s/MjAyNmgbWzE1OzFIG1szODs1OzA7NDlt4pSM4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA',
  '4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA4pSA',
  '4pSA4pSA4pSA4pSA4pSA4pSQG1sxNjsxSOKUghtbMTY7NDBI4pSCG1sxNzsxSOKUghtbMTc7N0gbWzFtG1szODs1OzQ7NDlt',
  'QSBuZXcgVmliZSByZWxlYXNlIGlzIGF2YWlsYRtbMTc7NDBIG1syMm0bWzM4OzU7MDs0OW3ilIIbWzE4OzFI4pSCG1sxODsx',
  'NUgbWzM5OzQ5bTMuMi44G1sxODsyMUjihpIbWzE4OzIzSDkuOS45G1sxODs0MEgbWzM4OzU7MDs0OW3ilIIbWzE5OzFI4pSC',
  'G1sxOTs0MEjilIIbWzIwOzFI4pSCG1syMDs3SBtbMW0bWzM4OzU7MDs0ODs1OzdtIFVwZGF0ZSBub3cgG1syMDsyNEgbWzIy',
  'bRtbMzk7NDltQ29udGludWUbWzIwOzMzSHdpG1syMDs0MEgbWzM4OzU7MDs0OW3ilIIbWzIxOzFI4pSCG1syMTs0MEjilIIb',
  'WzIyOzFI4pSCG1syMjs5SBtbMW0bWzM4OzU7NDs0OW3ihpAbWzIyOzEwSOKGkhtbMjI7MTFIG1syMm0bWzJtG1szOTs0OW0g',
  'bmF2aWdhdGUgIBtbMjJtG1sxbRtbMzg7NTs0OzQ5bUVudGVyG1syMm0bWzJtG1szOTs0OW0gc2VsZWN0G1syMjs0MEgbWzIy',
  'bRtbMzg7NTswOzQ5beKUghtbMjM7MUjilIIbWzIzOzQwSOKUghtbMjQ7MUjilIIbWzI0OzQwSOKUghtbMjU7MUjilJTilIDi',
  'lIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDi',
  'lIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilIDilJgbWzM5bRtbNDltG1s1OW0bWzBtG1s/MjVsG1s/MjAy',
  'Nmw='
].join('')

describe('detectTerminalWaitBlockedReason', () => {
  it('reports the Vibe update menu from the tail Orca builds out of its raw bytes', () => {
    const normalized = normalizeTerminalChunk(
      Buffer.from(VIBE_UPDATE_MENU_40_COLUMNS, 'base64').toString('utf8')
    )
    const tail = appendNormalizedToTailBuffer(
      EMPTY_TAIL_LINE_RING,
      '',
      normalized.text,
      null,
      normalized.hasVerticalControl
    )
    const text = readTerminalWaitText({
      tailBuffer: tail.lines,
      tailPartialLine: tail.partialLine,
      tailPreview: null
    })
    expect(detectTerminalWaitBlockedReason(text)).toBe('agent-update-prompt')
  })

  it('does not take a reply quoting the Vibe update menu for the menu', () => {
    expect(
      detectTerminalWaitBlockedReason('The menu says "A new Vibe release" and "Update now".\n>')
    ).toBeNull()
  })
})
