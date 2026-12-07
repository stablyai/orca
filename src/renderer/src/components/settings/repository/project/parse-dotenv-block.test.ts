import { describe, expect, it } from 'vitest'
import { parseDotenvBlock } from './parse-dotenv-block'

function values(text: string): Record<string, string> {
  return Object.fromEntries(parseDotenvBlock(text).entries)
}

describe('parseDotenvBlock', () => {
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
})
