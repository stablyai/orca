import { describe, expect, it } from 'vitest'
import { terminalFontReadParamsSchema } from '../../mobile-web-shell/bridge/native-capabilities/bridge-native-verbs'
import {
  importedTerminalFontFromBase64,
  parseImportedTerminalFontChoice,
  readImportedTerminalFont
} from './imported-terminal-font'

describe('the font file a page may ask the shell for', () => {
  it('names only a file this app wrote', () => {
    const read = (fileName: string) =>
      terminalFontReadParamsSchema.safeParse({ fileName, offset: 0 }).success
    expect(read('font-1767000000000.ttf')).toBe(true)
    for (const fileName of [
      '../font-1.ttf',
      'font-1.ttf/../../hosts.json',
      'terminal-fonts/font-1.ttf',
      'font-1.json',
      'font-.ttf',
      ''
    ]) {
      expect(read(fileName), fileName).toBe(false)
    }
  })

  it('drops a stored choice whose file name is not one', () => {
    expect(
      parseImportedTerminalFontChoice(JSON.stringify({ name: 'x', fileName: '../hosts.json' }))
    ).toBeNull()
    expect(
      parseImportedTerminalFontChoice(JSON.stringify({ name: 'D2Coding', fileName: 'font-1.ttf' }))
    ).toEqual({ name: 'D2Coding', fileName: 'font-1.ttf' })
  })
})

describe('the font a terminal document accepts', () => {
  it('takes a font data URL and nothing that could leave the CSS url()', () => {
    const font = importedTerminalFontFromBase64('font-1.woff2', 'd09GMg==')
    expect(font).toEqual({ id: 'font-1.woff2', source: 'data:font/woff2;base64,d09GMg==' })
    expect(readImportedTerminalFont(font)).toEqual(font)
    for (const source of [
      'https://example.com/font.woff2',
      'data:text/html;base64,d09GMg==',
      'data:font/woff2;base64,d09GMg==) format("woff2"), url(https://example.com/x',
      ''
    ]) {
      expect(readImportedTerminalFont({ id: 'font-1.woff2', source }), source).toBeNull()
    }
  })
})
