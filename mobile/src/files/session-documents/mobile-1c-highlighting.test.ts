import { describe, expect, it } from 'vitest'
import { createMobileFilePreviewDocument } from '../preview/mobile-file-preview-syntax'
import {
  highlightMobileCode,
  highlightMobileDiffLines,
  resolveMobileSyntaxLanguage
} from './mobile-file-syntax'

describe('mobile 1C and OneScript highlighting', () => {
  it.each(['src/Модуль.BSL', 'scripts/build.os'])('highlights %s in the file preview', (path) => {
    const lines = ['Процедура Выполнить()', '  Сообщить("Готово");', 'КонецПроцедуры']
    const doc = createMobileFilePreviewDocument(path, lines.join('\n'), 'plaintext')

    expect(doc.getLine(0).highlighted).toBe(false)
    expect(doc.highlightBlock(0)).toBe(true)
    expect(doc.getLine(0).segments).toContainEqual({
      text: lines[0],
      kind: 'function'
    })
    expect(doc.getLine(1).segments).toContainEqual({ text: '"Готово"', kind: 'string' })
    expect(
      lines.map((_, i) =>
        doc
          .getLine(i)
          .segments.map((segment) => segment.text)
          .join('')
      )
    ).toEqual(lines)
  })

  it.each(['1c', 'bsl', 'onescript', 'os'])(
    'uses the same grammar for %s code fences',
    (language) => {
      const result = highlightMobileCode('Если Истина Тогда', language)
      expect(result.highlighted).toBe(true)
      expect(result.segments).toContainEqual({ text: 'Если', kind: 'keyword' })
    }
  )

  it('highlights OneScript in a mobile diff', () => {
    const line = { kind: 'add', text: 'Если Истина Тогда' }
    const [result] = highlightMobileDiffLines([line], resolveMobileSyntaxLanguage('script.os'))
    expect(result?.highlighted).toBe(true)
    expect(result?.segments).toContainEqual({ text: 'Если', kind: 'keyword' })
    expect(result?.segments.map((segment) => segment.text).join('')).toBe(line.text)
  })
})
