// @vitest-environment happy-dom
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { parseIpynb } from './ipynb-parse'
import { useIpynbDocumentEditing } from './useIpynbDocumentEditing'

const tempDir = mkdtempSync(join(tmpdir(), 'orca-ipynb-editing-'))
afterAll(() => rmSync(tempDir, { recursive: true, force: true }))

// Written the way Jupyter does: indent 1, sorted keys, floats and ints as Python prints them.
const pythonWritten = `{
 "cells": [
  {
   "cell_type": "code",
   "execution_count": 3,
   "id": "c1",
   "metadata": {},
   "outputs": [],
   "source": [
    "x = 1\\n"
   ]
  },
  {
   "cell_type": "code",
   "execution_count": null,
   "id": "c2",
   "metadata": {
    "lr": 1e-05,
    "scale": 2.0,
    "seed": 12345678901234567890
   },
   "outputs": [
    {
     "data": {
      "application/json": {
       "loss": 1000.0,
       "step": 1e+22
      }
     },
     "execution_count": 2,
     "metadata": {},
     "output_type": "execute_result"
    }
   ],
   "source": [
    "y = 2\\n"
   ]
  }
 ],
 "metadata": {},
 "nbformat": 4,
 "nbformat_minor": 5
}
`

describe('useIpynbDocumentEditing saved file', () => {
  it('keeps the number text of cells the user did not edit', async () => {
    const path = join(tempDir, 'numbers.ipynb')
    writeFileSync(path, pythonWritten)
    const { result } = renderHook(() =>
      useIpynbDocumentEditing({
        content: pythonWritten,
        fileId: path,
        notebook: parseIpynb(pythonWritten),
        onContentChange: (next) => writeFileSync(path, next),
        onDirtyStateHint: vi.fn(),
        onDeactivateEditor: vi.fn()
      })
    )
    await act(async () => {
      result.current.updateCellSource(0, 'x = 10\n')
      result.current.flushSourceDrafts()
    })
    const saved = readFileSync(path, 'utf8')
    expect(saved).toContain('"x = 10\\n"')
    expect(saved.replace('x = 10', 'x = 1')).toBe(pythonWritten)
  })
})
