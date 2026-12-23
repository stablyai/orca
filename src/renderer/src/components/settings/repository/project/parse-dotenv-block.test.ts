import { describe, expect, it } from 'vitest'
import { parseDotenvBlock } from './parse-dotenv-block'

function values(text: string): Record<string, string> {
  return Object.fromEntries(parseDotenvBlock(text).entries)
}

describe('parseDotenvBlock', () => {
  it('accepts a tab after the export keyword', () => {
    expect(parseDotenvBlock('export\tFEATURE_FLAG=enabled')).toEqual({
      entries: [['FEATURE_FLAG', 'enabled']],
      skippedCount: 0
    })
  })

  it('decodes double-quoted escapes in one pass', () => {
    expect(
      values(
        [
          String.raw`WINDOWS_PATH="C:\\new\\tools\\bin"`,
          String.raw`LITERAL="\\n"`,
          String.raw`ESCAPED="a\nb\"c"`,
          'TRAILING_SLASH="C:\\dir\\"'
        ].join('\n')
      )
    ).toEqual({
      WINDOWS_PATH: String.raw`C:\new\tools\bin`,
      LITERAL: String.raw`\n`,
      ESCAPED: 'a\nb"c',
      TRAILING_SLASH: 'C:\\dir\\'
    })
  })

  it('keeps single-quoted and backtick values literal, including inner quotes', () => {
    expect(
      values(
        [
          String.raw`RAW='C:\\tools'`,
          String.raw`PATH_LIKE='a\nb'`,
          `APOSTROPHE='it's'`,
          'TICKS=`a # b`'
        ].join('\n')
      )
    ).toEqual({
      RAW: String.raw`C:\\tools`,
      PATH_LIKE: String.raw`a\nb`,
      APOSTROPHE: "it's",
      TICKS: 'a # b'
    })
  })

  it('strips inline comments that follow whitespace outside quotes', () => {
    expect(
      values(
        [
          'KEY="value" # local',
          `APOSTROPHE='it's' # note`,
          'URL=postgres://x/db # local',
          'PLAIN=abc\t# note',
          'EMPTY= # nothing'
        ].join('\n')
      )
    ).toEqual({
      KEY: 'value',
      APOSTROPHE: "it's",
      URL: 'postgres://x/db',
      PLAIN: 'abc',
      EMPTY: ''
    })
  })

  it('keeps # inside quotes and when not preceded by whitespace', () => {
    expect(
      values(
        [
          'COLOR="#fff"',
          'PASS="a#b"',
          `TOKEN='a # b'`,
          'FRAGMENT=http://h/p#frag',
          'HEX=#ff0000'
        ].join('\n')
      )
    ).toEqual({
      COLOR: '#fff',
      PASS: 'a#b',
      TOKEN: 'a # b',
      FRAGMENT: 'http://h/p#frag',
      HEX: '#ff0000'
    })
  })

  const PEM = ['-----BEGIN KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC==', '-----END KEY-----']

  it.each([
    ['double-quoted', `KEY="${PEM.join('\n')}"`, '\n'],
    ['single-quoted', `KEY='${PEM.join('\n')}'`, '\n'],
    ['backtick-quoted', `KEY=\`${PEM.join('\n')}\``, '\n'],
    ['CRLF input', `KEY="${PEM.join('\r\n')}"`, '\r\n'],
    ['closing quote followed by a comment', `KEY="${PEM.join('\n')}" # key`, '\n']
  ])('reads a %s value that spans lines', (_name, line, newline) => {
    const parsed = parseDotenvBlock(`A=1${newline}${line}${newline}B=2`)
    expect(parsed.skippedCount).toBe(0)
    expect(Object.fromEntries(parsed.entries)).toEqual({ A: '1', KEY: PEM.join('\n'), B: '2' })
  })

  it('decodes escapes and keeps trailing spaces in a multi-line double-quoted value', () => {
    expect(values('KEY="a\\nb  \nc\\"d"')).toEqual({ KEY: 'a\nb  \nc"d' })
  })

  it('does not swallow later lines when quotes never close', () => {
    const parsed = parseDotenvBlock('A="oops\nB=2\nC=\'x\nD="y\nE=3')
    expect(Object.fromEntries(parsed.entries)).toEqual({
      A: '"oops',
      B: '2',
      C: "'x",
      D: '"y',
      E: '3'
    })
    expect(parsed.skippedCount).toBe(0)
  })

  it('skips escaped quotes when finding the end of a multi-line value', () => {
    expect(values('KEY="{\n  \\"a\\": 1\n}"\nB=2')).toEqual({ KEY: '{\n  "a": 1\n}', B: '2' })
  })

  // dotenv ends both values at the closing ]" or }" line; escaped quotes are decoded here.
  it('does not end a multi-line value at an escaped quote that ends a line', () => {
    expect(values('CONFIG="[\n  \\"one\\",\n  \\"two\\"\n]"\nB=2')).toEqual({
      CONFIG: '[\n  "one",\n  "two"\n]',
      B: '2'
    })
    expect(values('OBJ="{\n  \\"a\\": 1,\n  \\"b\\": \\"x\\"\n}"\nB=2')).toEqual({
      OBJ: '{\n  "a": 1,\n  "b": "x"\n}',
      B: '2'
    })
  })

  it.each(['"', "'", '`'])('does not merge later lines into a stray %s quote', (q) => {
    expect(values(`A=${q}oops\nB=2\nC=${q}x${q}\nD=4`)).toEqual({
      A: `${q}oops`,
      B: '2',
      C: 'x',
      D: '4'
    })
    expect(values(`A=${q}\nB=2\nC=${q}x${q}`)).toEqual({ A: q, B: '2', C: 'x' })
    expect(values(`MSG=${q}hello${q} world\nB=2\nNAME=${q}bob${q}`)).toEqual({
      MSG: `${q}hello${q} world`,
      B: '2',
      NAME: 'bob'
    })
    expect(values(`A=${q}v${q};\nB=2\nC=${q}z${q}`)).toEqual({ A: `${q}v${q};`, B: '2', C: 'z' })
  })

  it('does not merge later lines after a malformed multi-line value or comment', () => {
    expect(values('A="line1\nline2" extra\nB="z"')).toEqual({ A: '"line1', B: 'z' })
    expect(values('P="C:\\dir\\" # c\nB="x"')).toEqual({ P: '"C:\\dir\\"', B: 'x' })
    expect(values("A='oops\n# don't use 'this'\nB=2")).toEqual({ A: "'oops", B: '2' })
  })
})
