// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { expect, it } from 'vitest'
import { modelRevealPosition } from './monaco-reveal-range'

// Ripgrep's position: BOM dropped, lines split at LF only, column in UTF-16 code units from the LF line start.
function ripgrepPosition(content: string, needle: string): { line: number; column: number } {
  const text = content.replace(/^\uFEFF/, '')
  const at = text.indexOf(needle)
  const before = text.slice(0, at)
  return { line: before.split('\n').length, column: at - before.lastIndexOf('\n') }
}

it.each([
  ['a lone CR before the match on its line', 'alpha\rbeta target\rgamma\n', 2, 6],
  ['lone CRs on earlier lines and before the match', 'a\rb\nc\rd\re target\n', 5, 3],
  ['a lone CR after the match', 'target\rnext\n', 1, 1],
  ['CRLF mixed with a lone CR', 'a\rb\r\ntarget\r', 3, 1],
  ['astral characters before the match', 'x\r😀😀 target\n', 2, 6],
  ['a UTF-8 BOM and a lone CR on the first line', '\uFEFFab\rcd target\n', 2, 4],
  ['a UTF-8 BOM without a lone CR before the match', '\uFEFFab target\rcd\n', 1, 4],
  ['LF only', 'a\nb target\n', 2, 3],
  ['CRLF only', 'a\r\nb target\r\n', 2, 3]
])('maps a search position to the Monaco model with %s', (_name, content, line, column) => {
  const found = modelRevealPosition(content, {
    ...ripgrepPosition(content, 'target'),
    lfPosition: true
  })
  const model = monaco.editor.createModel(content, 'plaintext')
  const text = model.getValueInRange(new monaco.Range(line, column, line, column + 6))
  model.dispose()

  expect(found).toEqual({ line, column })
  expect(text).toBe('target')
})

it.each([
  ['without the search flag', 'a\rb target\n', { line: 1, column: 5 }],
  [
    'for a line past the end of the file',
    'a\rb target\n',
    { line: 9, column: 5, lfPosition: true }
  ],
  [
    'when the file has too many line breaks to scan at click time',
    `${'\r'.repeat(600_000)}target\n`,
    { line: 1, column: 600_001, lfPosition: true }
  ]
])('keeps the position unchanged %s', (_name, content, position) => {
  expect(modelRevealPosition(content, position)).toEqual({
    line: position.line,
    column: position.column
  })
})
