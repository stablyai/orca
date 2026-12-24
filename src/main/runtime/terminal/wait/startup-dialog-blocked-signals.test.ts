import { describe, expect, it } from 'vitest'
import { loadHeadlessEmulator } from '../../../daemon/emulation/headless-emulator-loader'
import { OrcaRuntimeService } from '../../orca-runtime'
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

const VIBE_UPDATE_MENU = Buffer.from(VIBE_UPDATE_MENU_40_COLUMNS, 'base64').toString('utf8')

// A resumed Vibe mid-turn in a narrow pane: no banner, and an empty `ctx` gauge.
const VIBE_MID_TURN_SCREEN = [
  '\x1b[2J\x1b[?1049l\x1b[?1049h\x1b[2J',
  '\x1b[35;2H\u2847\x1b[35;4HGenerating\u2026\x1b[35;16H(12s\x1b[35;21HEsc/Ctrl+C\x1b[35;32Hto\x1b[35;35Hinter',
  `\x1b[37;1H${'\u2500'.repeat(24)}\x1b[37;26Haccept\x1b[37;33Hedits\x1b[37;39H\u2500`,
  `\x1b[38;1H>\x1b[39;1H${'\u2500'.repeat(40)}`,
  '\x1b[40;1H~/repo\x1b[40;36Hctx'
].join('')

function detectAfterOutput(...chunks: string[]) {
  let lines: Parameters<typeof appendNormalizedToTailBuffer>[0] = EMPTY_TAIL_LINE_RING
  let partialLine = ''
  for (const chunk of chunks) {
    const { text, hasVerticalControl } = normalizeTerminalChunk(chunk)
    const tail = appendNormalizedToTailBuffer(lines, partialLine, text, null, hasVerticalControl)
    lines = tail.lines
    partialLine = tail.partialLine
  }
  return detectTerminalWaitBlockedReason(
    readTerminalWaitText({ tailBuffer: lines, tailPartialLine: partialLine, tailPreview: null })
  )
}

describe('detectTerminalWaitBlockedReason', () => {
  it('reports the Vibe update menu from the tail Orca builds out of its raw bytes', () => {
    expect(detectAfterOutput(VIBE_UPDATE_MENU)).toBe('agent-update-prompt')
  })

  it('drops an answered Vibe update menu once the main screen paints, until a new menu opens', () => {
    expect(detectAfterOutput(VIBE_UPDATE_MENU, VIBE_MID_TURN_SCREEN)).toBeNull()
    expect(detectAfterOutput(VIBE_UPDATE_MENU, VIBE_MID_TURN_SCREEN, VIBE_UPDATE_MENU)).toBe(
      'agent-update-prompt'
    )
  })

  it('does not take a reply quoting the Vibe update menu for the menu', () => {
    expect(
      detectTerminalWaitBlockedReason('The menu says "A new Vibe release" and "Update now".\n>')
    ).toBeNull()
  })

  it('reports the Claude 2.1.332 Code Mode menu, not text that mentions it', () => {
    const menu = [
      '  Code Mode (experimental)',
      '',
      '  \u276f No, start without it',
      '    Yes, turn on Code Mode',
      '',
      '  Enter to confirm \u00b7 Esc to start without it'
    ].join('\n')
    expect(detectTerminalWaitBlockedReason(menu)).toBe('agent-startup-menu-prompt')
    expect(
      detectTerminalWaitBlockedReason(
        'Pick "Yes, turn on Code Mode".\nCode Mode (experimental) is on\nEnter to confirm \u00b7 Esc to cancel'
      )
    ).toBeNull()
  })

  it('ends an exited Vibe update menu at a shell prompt that sends no shell markers', async () => {
    await loadHeadlessEmulator()
    const runtime = new OrcaRuntimeService()
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => 'zsh',
      getSize: () => ({ cols: 40, rows: 40 })
    })
    runtime.registerPty('pty-vibe', 'wt-vibe')
    const handle = 'term-vibe'
    runtime.registerPreAllocatedHandleForPty('pty-vibe', handle)
    try {
      runtime.onPtyData('pty-vibe', `\x1b[?1049h${VIBE_UPDATE_MENU}`, 10_000)
      expect(await runtime.getTerminalInteractiveWait(handle)).toMatchObject({
        reason: 'agent-update-prompt'
      })

      runtime.onPtyData('pty-vibe', '\x1b[?1049l\r\n~/repo $ ', 10_001)
      expect(await runtime.getTerminalInteractiveWait(handle)).toBeNull()
      expect((await runtime.getTerminalAgentStatus(handle)).status).not.toBe('permission')
    } finally {
      await runtime.onPtyExit('pty-vibe', 0)
    }
  })
})
