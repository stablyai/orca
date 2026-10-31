import { describe, expect, it } from 'vitest'
import { TerminalFilePeekLineWindow } from './terminal-file-peek-line-window'

const encode = (source: string) => new TextEncoder().encode(source)

describe('TerminalFilePeekLineWindow', () => {
  it('decodes UTF-8 and CRLF split across chunk boundaries', () => {
    const window = new TerminalFilePeekLineWindow(2)
    for (const byte of encode('café\r\n🦀 code\r\nlast')) {
      window.push(new Uint8Array([byte]))
    }
    expect(window.finish(true)).toEqual({
      kind: 'text',
      firstLineNumber: 1,
      targetLine: 2,
      lines: ['café', '🦀 code', 'last'],
      truncatedLines: false
    })
  })

  it('numbers a window that ends at the end of the file', () => {
    const window = new TerminalFilePeekLineWindow(27)
    window.push(encode(Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join('\n')))
    const result = window.finish(true)
    expect(result).toMatchObject({ kind: 'text', firstLineNumber: 11, targetLine: 27 })
    expect(result.kind === 'text' && result.lines[16]).toBe('line 27')
  })

  it('refuses a line past the end instead of marking another one', () => {
    const window = new TerminalFilePeekLineWindow(4)
    window.push(encode('one\ntwo\nthree'))
    expect(window.finish(true)).toEqual({ kind: 'notice', reason: 'line-out-of-range' })
  })
})
