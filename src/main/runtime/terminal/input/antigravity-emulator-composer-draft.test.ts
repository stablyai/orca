import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { readAntigravityEmulatorComposerDraft } from './agent-composer-draft-reader'

const COLS = 120
const RULE = '─'.repeat(COLS)
const FIXTURES_DIR = join(__dirname, '../../__fixtures__')

async function readAfter(bytes: string): Promise<string | null> {
  const emulator = new HeadlessEmulator({ cols: COLS, rows: 40, scrollback: 200 })
  try {
    await emulator.write(bytes)
    return readAntigravityEmulatorComposerDraft(emulator)
  } finally {
    emulator.dispose()
  }
}

// agy 1.6 draws on the alternate screen with the cursor parked after `> `.
function agyScreen(composerRow: string, cursorCol: number): string {
  const rows = [RULE, composerRow, RULE, 'cwd: /tmp/project · session name: Fix login']
  return `\x1b[?1049h\x1b[2J\x1b[H${rows.join('\r\n')}\x1b[2;${cursorCol}H`
}

describe('readAntigravityEmulatorComposerDraft', () => {
  it('reads the idle mode hint on the alternate screen as an empty composer', async () => {
    const hint =
      '> \x1b[90mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[0m'
    expect(await readAfter(agyScreen(hint, 3))).toBe('')
  })

  it('reads a pasted rename and a typed draft as their text', async () => {
    expect(await readAfter(agyScreen('> /rename Fix login', 20))).toBe('/rename Fix login')
    expect(
      await readAfter(
        readFileSync(
          join(FIXTURES_DIR, 'antigravity-1-4-11-draft-with-background-task.txt'),
          'utf8'
        )
      )
    ).toBe('unsent draft')
  })

  it('never reads empty while a turn runs or a dialog shows', async () => {
    for (const fixture of [
      'antigravity-busy-mid-turn.txt',
      'antigravity-dialog-trust-workspace.txt'
    ]) {
      expect(await readAfter(readFileSync(join(FIXTURES_DIR, fixture), 'utf8'))).toBeNull()
    }
  })
})
