import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Terminal } from '@xterm/headless'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveTypecheckBunExecutable } from '../../../../config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs'
import { activateOrcaTerminalUnicodeProvider } from '../../../shared/terminal/appearance/terminal-unicode-provider'
import { enablePlainOutputFastPath } from './plain-output-fast-path'

type Cell = {
  content: number
  fg: number
  bg: number
  combinedData: string
  extended?: { ext: number; urlId: number }
}
type Line = { isWrapped: boolean; length: number; loadCell(column: number, cell: Cell): void }
type Buffer = {
  x: number
  y: number
  ybase: number
  scrollTop: number
  scrollBottom: number
  lines: { length: number; get(index: number): Line }
}
type Core = {
  writeSync(data: string | Uint8Array): void
  buffers: { normal: Buffer; alt: Buffer; active: Buffer }
  _inputHandler: {
    _parser: { precedingJoinState: number; currentState: number }
    _oscLinkService: { _dataByLinkId: Map<number, { lines: { line: number }[] }> }
  }
}

function coreOf(terminal: Terminal): Core {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the comparison needs private screen state.
  return (terminal as unknown as { _core: Core })._core
}

const nodeRequire = createRequire(import.meta.url)
let bundleDir = ''
let TypedSourceTerminal: typeof Terminal

// Compiled by Bun, as in the AOT builds; the test runner cannot compile xterm's decorators.
beforeAll(() => {
  bundleDir = mkdtempSync(join(tmpdir(), 'orca-xterm-typed-source-'))
  const packageDir = dirname(nodeRequire.resolve('@xterm/headless/package.json'))
  const bundle = join(bundleDir, 'xterm.cjs')
  const bun = resolveTypecheckBunExecutable(process.cwd())
  execFileSync(bun ?? 'bun', [
    'build',
    join(packageDir, 'source/index.ts'),
    '--target=node',
    '--format=cjs',
    '--outfile',
    bundle
  ])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bundle exports the package's own API.
  TypedSourceTerminal = (nodeRequire(bundle) as { Terminal: typeof Terminal }).Terminal
})

afterAll(() => rmSync(bundleDir, { recursive: true, force: true }))

function createTerminal(cols: number, rows: number, fast: boolean): Terminal {
  const terminal = new (fast ? TypedSourceTerminal : Terminal)({
    cols,
    rows,
    scrollback: 30,
    allowProposedApi: true,
    logLevel: 'off'
  })
  terminal.loadAddon(new Unicode11Addon())
  activateOrcaTerminalUnicodeProvider(terminal)
  if (fast) {
    expect(enablePlainOutputFastPath(terminal)).toBe(true)
  }
  return terminal
}

function screenState(terminal: Terminal): string {
  const core = coreOf(terminal)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: loadCell fills this cell.
  const cell = terminal.buffer.active.getNullCell() as unknown as Cell
  const readBuffer = (buffer: Buffer): unknown[] => {
    const rows: unknown[] = [
      buffer.x,
      buffer.y,
      buffer.ybase,
      buffer.scrollTop,
      buffer.scrollBottom
    ]
    for (let row = 0; row < buffer.lines.length; row += 1) {
      const line = buffer.lines.get(row)
      const cells: unknown[] = [line.isWrapped]
      for (let column = 0; column < line.length; column += 1) {
        line.loadCell(column, cell)
        const { content, fg, bg, combinedData, extended } = cell
        cells.push(content, fg, bg, combinedData, extended?.ext, extended?.urlId)
      }
      rows.push(cells)
    }
    return rows
  }
  const input = core._inputHandler
  return JSON.stringify([
    core.buffers.active === core.buffers.alt,
    input._parser.precedingJoinState,
    input._parser.currentState,
    [...input._oscLinkService._dataByLinkId.values()].map((link) => link.lines.map((l) => l.line)),
    readBuffer(core.buffers.normal),
    readBuffer(core.buffers.alt)
  ])
}

type Resize = { cols: number; rows: number }

function expectSameScreen(
  cols: number,
  rows: number,
  writes: readonly (string | Uint8Array | Resize)[]
) {
  const slow = createTerminal(cols, rows, false)
  const fast = createTerminal(cols, rows, true)
  for (const [index, write] of writes.entries()) {
    for (const terminal of [slow, fast]) {
      if (typeof write === 'string' || write instanceof Uint8Array) {
        coreOf(terminal).writeSync(write)
      } else {
        terminal.resize(write.cols, write.rows)
      }
    }
    if (screenState(fast) !== screenState(slow)) {
      throw new Error(
        `Screens differ at ${cols}x${rows} after ${JSON.stringify(writes.slice(0, index + 1))}`
      )
    }
  }
  slow.dispose()
  fast.dispose()
}

const PIECES: readonly ((random: (limit: number) => number) => string)[] = [
  (random) => 'hello world '.slice(random(8)),
  (random) => String.fromCharCode(0x20 + random(0x5f)),
  (random) => 'xyz~'.repeat(random(24)),
  () => '漢字',
  () => '한',
  () => '😀',
  () => '👩\u200d💻a',
  () => '👩\u200d',
  () => '\u200d',
  () => '\u200da',
  () => 'e\u0301',
  () => '\u0301',
  () => '\xad',
  () => '\ufeff',
  () => '\ud83d',
  () => '\x7f',
  () => '\r\n',
  () => '\n',
  () => '\r',
  () => '\b',
  () => '\t',
  (random) => `\x1b[${1 + random(12)};${1 + random(45)}H`,
  (random) => `\x1b[${random(48)}m`,
  (random) => `\x1b[38;5;${random(255)};48;2;${random(255)};1;2m`,
  (random) => `\x1b[${random(12)};${random(45)}H${['', 'a', '漢', '\u0301', '\xad'][random(5)]}`,
  () => '\x1b[H',
  () => '\x1b[;5H',
  () => '\x1b[70000;2H',
  () => '\x1b[2:3H',
  () => '\x1b[38;5m',
  () => '─│┌',
  (random) => `\x1b[1;7;3${random(8)}m`,
  () => '\x1b[22;23;27;39;49m',
  () => '\x1b[5;8;9m',
  () => '\x1b[25;28;29m',
  () => '\x1b[4:3m',
  () => '\x1b[58;5;9m',
  () => '\x1b[0m',
  () => '\x1b[4h',
  () => '\x1b[4l',
  () => '\x1b[?7l',
  () => '\x1b[?7h',
  () => '\x1b[?6h',
  () => '\x1b[?6l',
  () => '\x1b(0',
  () => '\x1b(B',
  () => '\x1b[K',
  (random) => `\x1b[${random(4)}K`,
  (random) => `\x1b[4${random(8)}m\x1b[2K`,
  (random) => `\x1b[${random(9)}${'ABCDGX'[random(6)]}`,
  (random) => `\x1b[${random(9)}${'ABCDGX'[random(6)]}${['a', '漢', '\t', '\x1b[1K'][random(4)]}`,
  () => '漢a\t漢\t',
  () => '\x1b[2J',
  (random) => `\x1b[${1 + random(5)}P`,
  (random) => `\x1b[${1 + random(5)}@`,
  (random) => `\x1b[${1 + random(4)}L`,
  (random) => `\x1b[${1 + random(4)}M`,
  (random) => `\x1b[${1 + random(4)}S`,
  () => '\x1bM',
  () => '\x1b[2;8r',
  () => '\x1b[r',
  () => '\x1b]8;;http://a.b\x07',
  () => '\x1b]8;;\x07',
  () => '\x1b[?1049h',
  () => '\x1b[?1049l',
  () => '\x1b[5b',
  () => '\x1b7',
  () => '\x1b8',
  () => '\x1b[1"q',
  () => '\x1b[0"q',
  () => '\x1b[!p',
  () => '\x1bc'
]

function createRandom(seed: number): (limit: number) => number {
  let state = seed
  return (limit) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff
    return (state >> 8) % limit
  }
}

function randomStream(random: (limit: number) => number, pieces: number): string {
  let stream = ''
  for (let index = 0; index < pieces; index += 1) {
    stream += PIECES[random(PIECES.length)](random)
  }
  return stream
}

describe('plain output fast path', () => {
  it.each([
    ['a letter after an emoji joiner in an earlier write', ['👩\u200d', 'abc']],
    ['a letter after a joined narrow character', ['x\u200d', 'abc']],
    ['half of a wide character overwritten', ['漢字\r', 'x', 'yz']],
    ['the right half of a wide character overwritten', ['漢字\x1b[2G', 'x']],
    ['hyperlinked text over two rows', ['\x1b]8;;http://a.b\x07', 'ab\r\ncd', '\x1b]8;;\x07ef']],
    ['a link left open by a cursor restore', ['\x1b7\x1b]8;;http://a.b\x07', '\x1b8abc\r\nd']],
    [
      'text after a joiner that widened the last cell without wrapping',
      ['\x1b[?7l\x1b[20G', '👩\u200d', 'h[']
    ],
    ['a combining mark in the next write', ['abc', '\u0301', 'd']],
    ['wrapping exactly at the edge', ['x'.repeat(20), 'y', 'z'.repeat(41)]],
    ['no wrap at the edge', ['\x1b[?7l', 'abcdefghijklmnopqrstuvwxyz', '漢']],
    ['scrolling inside a region', ['\x1b[2;4r\x1b[2;1H', `a\r\nb\r\nc\r\nd\r\n${'e'.repeat(50)}`]],
    ['the alternate screen and back', ['one\x1b[?1049h', 'two'.repeat(20), '\x1b[?1049lthree']],
    ['a tab onto the right half of a wide character', ['1234567漢\rab\tX']],
    ['a move onto the right half of a wide character', ['1234567漢\rab\x1b[6CX']],
    ['a wrapped line erased in color', [`${'x'.repeat(25)}\x1b[44m\x1b[2K`]],
    ['a cursor move at the right edge', [`${'x'.repeat(20)}\x1b[2Dy`]],
    ['a move up inside a scroll region', ['\x1b[2;4r\x1b[3;1Ha\x1b[9Ab']],
    [
      'an erase that ends inside a wide character after the alternate screen shrank',
      ['\x1b[?1049h漢漢漢漢', { cols: 7, rows: 5 }, '\x1b[K']
    ],
    [
      'UTF-8 bytes split inside a character',
      [Uint8Array.of(0x61, 0xe6), Uint8Array.of(0xbc, 0xa2, 0x62)]
    ]
  ])('leaves the same screen as xterm for %s', (_name, writes) => {
    expectSameScreen(20, 5, writes)
  })

  it('leaves the same screen as xterm for random output split at random places', () => {
    for (let seed = 1; seed <= 150; seed += 1) {
      const random = createRandom(seed)
      const stream = randomStream(random, 150)
      const writes: string[] = []
      for (let offset = 0; offset < stream.length;) {
        const size = 1 + random(random(3) === 0 ? 3 : 60)
        writes.push(stream.slice(offset, offset + size))
        offset += size
      }
      expectSameScreen(2 + random(50), 3 + random(10), writes)
    }
  })
})
