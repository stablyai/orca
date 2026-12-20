import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { describe, expect, it } from 'vitest'
import { installTerminalOscLinkSpanNormalizer } from './terminal-osc-link-span-normalizer'

const PR = 'https://github.com/example/repo/pull/123'
const osc8 = (uri: string, text: string): string => `\x1b]8;;${uri}\x1b\\${text}\x1b]8;;\x1b\\`

type InternalCell = {
  getWidth(): number
  isUnderline(): number
  hasExtendedAttrs(): number
  extended: { urlId: number }
}

const write = (terminal: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => terminal.write(data, resolve))

/** Serializes `data` the way the daemon's headless emulator snapshots raw PTY output. */
async function serialized(data: string, rounds = 1): Promise<string> {
  for (let round = 0; round < rounds; round++) {
    const terminal = new Terminal({ cols: 80, rows: 6, allowProposedApi: true })
    const serializer = new SerializeAddon()
    terminal.loadAddon(serializer as never)
    await write(terminal, data)
    data = serializer.serialize()
    terminal.dispose()
  }
  return data
}

/** Rows as L (linked), U (underlined, unlinked), . (plain), _ (wide-char spacer). */
async function renderedCells(cols: number, data: string): Promise<string[]> {
  const terminal = new Terminal({ cols, rows: 6, allowProposedApi: true })
  installTerminalOscLinkSpanNormalizer(terminal)
  await write(terminal, data)
  const rows: string[] = []
  const buffer = terminal.buffer.active
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y)!
    let row = ''
    for (let x = 0; x < line.length; x++) {
      const cell = line.getCell(x) as unknown as InternalCell
      if (cell.hasExtendedAttrs() && cell.extended.urlId) {
        row += 'L'
      } else {
        row += cell.isUnderline() ? 'U' : cell.getWidth() ? '.' : '_'
      }
    }
    rows.push(row.replace(/[._]+$/, ''))
  }
  terminal.dispose()
  return rows.filter(Boolean)
}

describe('installTerminalOscLinkSpanNormalizer', () => {
  it('unlinks a closing paren and CJK prose wrapped into the URL hyperlink', async () => {
    expect(await renderedCells(80, `(${osc8(PR, `${PR}) は`)} Ready`)).toEqual([
      `.${'L'.repeat(PR.length)}`
    ])
  })

  it('unlinks trailing text on the soft-wrapped row of a URL hyperlink', async () => {
    expect(await renderedCells(30, osc8(PR, `${PR}) は Ready`))).toEqual([
      'L'.repeat(30),
      'L'.repeat(PR.length - 30)
    ])
  })

  it('keeps labeled and mismatched hyperlinks whole', async () => {
    expect(await renderedCells(80, osc8(PR, 'click) は'))).toEqual(['L'.repeat(9)])
    expect(await renderedCells(80, osc8('https://example.com/', `${PR}) は`))).toEqual([
      'L'.repeat(PR.length + 4)
    ])
  })

  it('drops the underline the serializer baked into restored trailing cells', async () => {
    const live = `(${osc8(PR, `${PR}) は`)} Ready\r\n`
    // Older links scroll far above the last one, as in a long scrollback replay.
    const history = `${live}${'filler\r\n'.repeat(600)}${live}`
    for (const rounds of [1, 2]) {
      const rows = await renderedCells(80, await serialized(history, rounds))
      expect(rows.filter((row) => /[LU]/.test(row))).toEqual([
        `.${'L'.repeat(PR.length)}`,
        `.${'L'.repeat(PR.length)}`
      ])
    }
  })

  it('matches each link to the URI opened at its own start', async () => {
    const other = 'https://github.com/example/repo/pull/777'
    const mismatch = osc8('https://example.com/other', `${other}) x`)
    const same = osc8(other, `${other}) は`)
    expect(await renderedCells(80, `${mismatch}\r\n`)).toEqual([`${'L'.repeat(other.length + 3)}`])
    expect(await renderedCells(80, `${same}\r\n${mismatch}\r\n`)).toEqual([
      'L'.repeat(other.length),
      'L'.repeat(other.length + 3)
    ])
    const replay = await serialized(`${mismatch}\r\n${same}\r\n${mismatch}\r\n`)
    expect(await renderedCells(80, replay)).toEqual([
      'L'.repeat(other.length + 3),
      'L'.repeat(other.length),
      'L'.repeat(other.length + 3)
    ])
  })

  it('unlinks trailing text when the link opens at the right margin', async () => {
    const cols = 48
    const data = `${'.'.repeat(cols)}${osc8(PR, `${PR}) は`)} Ready\r\n`
    const expected = ['L'.repeat(PR.length)]
    expect(await renderedCells(cols, data)).toEqual(expected)
    expect(await renderedCells(cols, await serialized(data))).toEqual(expected)
  })

  it('keeps underlines the program applied to text outside or apart from the link', async () => {
    const data = `\x1b[4mnote\x1b[24m ${osc8(PR, `${PR}\x1b[4:3m) は\x1b[24m`)}`
    const expected = [`UUUU.${'L'.repeat(PR.length)}UUUU`]
    expect(await renderedCells(80, data)).toEqual(expected)
    expect(await renderedCells(80, await serialized(data))).toEqual(expected)
  })
})
