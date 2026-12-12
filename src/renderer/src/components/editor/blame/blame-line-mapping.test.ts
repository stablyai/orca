// @vitest-environment happy-dom
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js'
import { describe, expect, it } from 'vitest'
import { mapBufferLinesToHead, splitBlameLines } from './blame-line-mapping'

describe('blame line mapping', () => {
  it('maps line 1 of a clean UTF-8 BOM file to HEAD', () => {
    const headText = '\uFEFFalpha\nbeta\ngamma'
    const model = monaco.editor.createModel(headText, 'plaintext')
    try {
      const mapping = mapBufferLinesToHead(splitBlameLines(headText), model.getLinesContent())
      expect(Array.from(mapping ?? [])).toEqual([0, 1, 2])
    } finally {
      model.dispose()
    }
  })
})
