import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import { readClaudeComposerSuggestion } from '#shared/terminal/input/claude-composer-suggestion'

const FIXTURES = join(__dirname, '../../__fixtures__')

function readMeta(name: string): { cols: number; rows: number; marks: Map<string, number> } {
  const meta: unknown = JSON.parse(readFileSync(join(FIXTURES, `${name}.meta.json`), 'utf8'))
  if (
    !meta ||
    typeof meta !== 'object' ||
    !('cols' in meta && typeof meta.cols === 'number') ||
    !('rows' in meta && typeof meta.rows === 'number') ||
    !('marks' in meta && meta.marks && typeof meta.marks === 'object')
  ) {
    throw new Error(`${name}.meta.json is not a recording's meta`)
  }
  const marks = new Map<string, number>()
  for (const [mark, offset] of Object.entries(meta.marks)) {
    marks.set(mark, Number(offset))
  }
  return { cols: meta.cols, rows: meta.rows, marks }
}

/** Replays a real Claude Code recording up to a settled screen through the host's own emulator. */
async function suggestionAt(name: string, mark: string): Promise<string | null> {
  const { cols, rows, marks } = readMeta(name)
  const end = marks.get(mark)
  if (end === undefined) {
    throw new Error(`${name}.meta.json has no ${mark} mark`)
  }
  const emulator = new HeadlessEmulator({ cols, rows, scrollback: 1000 })
  try {
    const bytes = readFileSync(join(FIXTURES, `${name}.txt`))
    await emulator.write(bytes.subarray(0, end).toString('utf8'))
    return readClaudeComposerSuggestion(emulator.getCursorLineContext())
  } finally {
    emulator.dispose()
  }
}

// Claude Code 2.1.246. Its default caret hides the native cursor and paints the suggestion's first
// glyph inverse; CLAUDE_CODE_NATIVE_CURSOR shows the native cursor instead.
it.each([
  // `Try "refactor <filepath>"`, the stock placeholder of a new session.
  ['claude-2-1-246-prompt-suggestion', 'startup', null],
  ['claude-2-1-246-prompt-suggestion', 'suggestion', 'run the tests next'],
  ['claude-2-1-246-prompt-suggestion', 'typed', null],
  // `/add-dir  <path>`: a command and its argument hint are the user's.
  ['claude-2-1-246-prompt-suggestion', 'slash-hint', null],
  ['claude-2-1-246-prompt-suggestion-native-cursor', 'suggestion', 'run the tests next'],
  ['claude-2-1-246-prompt-suggestion-native-cursor', 'typed', null],
  ['claude-2-1-246-prompt-suggestion-narrow', 'fits', 'run the tests next'],
  // A 38-column pane gets `rerun the integration benchmarks ag…`, cut to one row, not wrapped.
  ['claude-2-1-246-prompt-suggestion-narrow', 'cut-short', null]
])('reads %s at %s as %j', async (name, mark, expected) => {
  expect(await suggestionAt(name, mark)).toBe(expected)
})
