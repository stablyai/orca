import { expect, it } from 'vitest'
import { parseNotebookTooLargeToSaveMessage } from '../../../shared/editor/notebooks/notebook-file-size-limit'
import { serializeNotebookLike } from '../../../shared/editor/notebooks/notebook-json-format'
import { assertNotebookSaveFits } from './notebook-save-size'

function refusal(filePath: string, content: string, limit?: number): string | null {
  try {
    assertNotebookSaveFits(filePath, content, limit)
    return null
  } catch (caught) {
    return caught instanceof Error ? caught.message : 'not an Error'
  }
}

it('refuses a notebook save only past the limit, counted in UTF-8 bytes', () => {
  expect(refusal('a.ipynb', 'x'.repeat(10), 10)).toBeNull()
  expect(refusal('a.ipynb', 'x'.repeat(11), 10)).not.toBeNull()
  // Three bytes each: 9 fits, 12 does not, though both are under 10 characters.
  expect(refusal('a.ipynb', '€'.repeat(3), 10)).toBeNull()
  expect(refusal('a.ipynb', '€'.repeat(4), 10)).not.toBeNull()
  // Four bytes in two UTF-16 units each.
  expect(refusal('a.ipynb', '😀'.repeat(3), 10)).not.toBeNull()
  expect(refusal('a.json', 'x'.repeat(11), 10)).toBeNull()
  expect(refusal('A.IPYNB', 'x'.repeat(11), 10)).not.toBeNull()

  const message = refusal('a.ipynb', 'x'.repeat(3 * 1024 * 1024), 1024 * 1024)
  expect(message && parseNotebookTooLargeToSaveMessage(message)).toEqual({
    sizeMb: '3.0',
    limitMb: '128'
  })
})

it('refuses an edit of a mixed-format notebook that re-serializing grows past the limit', () => {
  // Pretty outer JSON, as Jupyter writes it, around a compact array another tool wrote.
  const compactRows = JSON.stringify(Array.from({ length: 500 }, (_, row) => ({ row })))
  const original = `{\n "cells": [\n  {\n   "cell_type": "code",\n   "metadata": {"rows": ${compactRows}},\n   "source": ["x"],\n   "outputs": []\n  }\n ],\n "metadata": {},\n "nbformat": 4,\n "nbformat_minor": 5\n}\n`
  const root: { cells: { source: string[] }[] } = JSON.parse(original)
  root.cells[0].source = ['y']
  const edited = serializeNotebookLike(root, original)
  expect(edited.length).toBeGreaterThan(original.length)

  // The file fits exactly at the limit; the same one-character edit does not.
  const limit = Buffer.byteLength(original)
  expect(refusal('mixed.ipynb', original, limit)).toBeNull()
  expect(refusal('mixed.ipynb', edited, limit)).not.toBeNull()
  expect(refusal('mixed.ipynb', edited, Buffer.byteLength(edited))).toBeNull()
})
