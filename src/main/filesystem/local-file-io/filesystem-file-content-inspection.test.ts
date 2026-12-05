import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getWrittenContentDiskSignature } from '../../../shared/file-write/disk-baseline-signature'
import {
  MAX_NOTEBOOK_FILE_SIZE,
  parseNotebookTooLargeMessage,
  parseNotebookTooLargeToSaveMessage
} from '../../../shared/editor/notebooks/notebook-file-size-limit'
import { serializeNotebookLike } from '../../../shared/editor/notebooks/notebook-json-format'
import { MAX_TEXT_FILE_SIZE, readLocalFileContent } from './filesystem-file-content-inspection'
import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-large-notebook-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

/** A notebook whose bytes are almost all one cell's saved stream output. */
function notebookPast(bytes: number): string {
  const line = 'epoch 0001 loss=0.123456 acc=0.987654 — '.padEnd(96, '.')
  const lines = JSON.stringify(Array.from({ length: Math.ceil(bytes / 100) }, () => `${line}\n`))
  return `{"cells":[{"cell_type":"code","id":"a","metadata":{},"execution_count":1,"source":["train()"],"outputs":[{"output_type":"stream","name":"stdout","text":${lines}}]}],"metadata":{},"nbformat":4,"nbformat_minor":5}\n`
}

it('opens and saves back a notebook past the text-file limit, which other text files keep', async () => {
  const content = notebookPast(MAX_TEXT_FILE_SIZE + 1024 * 1024)
  expect(Buffer.byteLength(content)).toBeGreaterThan(MAX_TEXT_FILE_SIZE)
  const notebookPath = join(dir, 'train.ipynb')
  const jsonPath = join(dir, 'train.json')
  await writeFile(notebookPath, content)
  await writeFile(jsonPath, content)

  const opened = await readLocalFileContent(notebookPath)
  expect(opened.isBinary).toBe(false)
  expect(opened.content === content).toBe(true)
  await expect(readLocalFileContent(jsonPath)).rejects.toThrow(/^File too large: /)

  const edited = opened.content.replace('"source":["train()"]', '"source":["train(epochs=2)"]')
  const saved = await writeLocalTextFileWithDiskPrecondition(notebookPath, edited, {
    expectedSignature: getWrittenContentDiskSignature(opened.content)
  })
  expect(saved.ok).toBe(true)
  const reopened = await readLocalFileContent(notebookPath)
  expect(reopened.content === edited).toBe(true)
  expect((await readFile(notebookPath)).equals(Buffer.from(edited))).toBe(true)
})

it('refuses a notebook past the notebook limit with its size and the limit', async () => {
  const notebookPath = join(dir, 'huge.ipynb')
  await writeFile(notebookPath, '')
  // Sparse: the size check refuses before any byte is read.
  await truncate(notebookPath, MAX_NOTEBOOK_FILE_SIZE + 1024 * 1024)

  const message = await readLocalFileContent(notebookPath).then(
    () => null,
    (caught: unknown) => (caught instanceof Error ? caught.message : null)
  )
  expect(message && parseNotebookTooLargeMessage(message)).toEqual({
    sizeMb: '129.0',
    limitMb: '128'
  })
})

it('saves a notebook edit without reformatting it, so it reopens with its outputs and metadata', async () => {
  // Compact JSON with structured metadata grows by half or more when re-indented.
  const rows = Array.from({ length: 20_000 }, (_, row) => ({ row, ok: row % 2 === 0 }))
  const notebook = {
    cells: [
      {
        cell_type: 'code',
        id: 'a',
        metadata: { profile: rows },
        execution_count: 1,
        source: ['train()'],
        outputs: [
          { output_type: 'display_data', metadata: {}, data: { 'application/json': { rows } } }
        ]
      }
    ],
    metadata: { widgets: { state: rows } },
    nbformat: 4,
    nbformat_minor: 5
  }
  const content = `${JSON.stringify(notebook)}\n`
  const notebookPath = join(dir, 'compact.ipynb')
  await writeFile(notebookPath, content)
  const opened = await readLocalFileContent(notebookPath)
  // The notebook view's edit: parse, change one cell's source, write back in the file's formatting.
  const root: { cells: { source: string[] }[] } = JSON.parse(opened.content)
  root.cells[0].source = ['train(epochs=2)']
  const edited = serializeNotebookLike(root, opened.content)
  expect(edited.length - content.length).toBe('["train(epochs=2)"]'.length - '["train()"]'.length)
  const saved = await writeLocalTextFileWithDiskPrecondition(notebookPath, edited, {
    expectedSignature: getWrittenContentDiskSignature(opened.content)
  })
  expect(saved.ok).toBe(true)

  const reopened = await readLocalFileContent(notebookPath)
  expect(JSON.parse(reopened.content)).toEqual({
    ...notebook,
    cells: [{ ...notebook.cells[0], source: ['train(epochs=2)'] }]
  })
})

it('refuses to save a notebook past the read limit and leaves the file on disk as it was', async () => {
  const notebookPath = join(dir, 'train.ipynb')
  const content = `${JSON.stringify({ cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 })}\n`
  await writeFile(notebookPath, content)
  const opened = await readLocalFileContent(notebookPath)

  // Multibyte: fewer characters than the limit, more UTF-8 bytes.
  const grown = '€'.repeat(Math.ceil((MAX_NOTEBOOK_FILE_SIZE + 1) / 3))
  expect(grown.length).toBeLessThan(MAX_NOTEBOOK_FILE_SIZE)
  const message = await writeLocalTextFileWithDiskPrecondition(notebookPath, grown, {
    expectedSignature: getWrittenContentDiskSignature(opened.content)
  }).then(
    () => null,
    (caught: unknown) => (caught instanceof Error ? caught.message : null)
  )
  expect(message && parseNotebookTooLargeToSaveMessage(message)?.limitMb).toBe('128')
  expect((await readFile(notebookPath)).equals(Buffer.from(content))).toBe(true)
})

it('saves an edit of a mixed-format notebook under the limit and reopens it intact', async () => {
  const rows = JSON.stringify(Array.from({ length: 2000 }, (_, row) => ({ row, ok: true })))
  const content = `{\n "cells": [\n  {\n   "cell_type": "code",\n   "id": "a",\n   "metadata": {"rows": ${rows}},\n   "execution_count": 1,\n   "source": ["train()"],\n   "outputs": [{"output_type": "display_data", "metadata": {}, "data": {"application/json": {"rows": ${rows}}}}]\n  }\n ],\n "metadata": {"widgets": ${rows}},\n "nbformat": 4,\n "nbformat_minor": 5\n}\n`
  const notebookPath = join(dir, 'mixed.ipynb')
  await writeFile(notebookPath, content)
  const opened = await readLocalFileContent(notebookPath)
  const root: { cells: { source: string[] }[] } = JSON.parse(opened.content)
  root.cells[0].source = ['train(epochs=2)']
  const edited = serializeNotebookLike(root, opened.content)

  const saved = await writeLocalTextFileWithDiskPrecondition(notebookPath, edited, {
    expectedSignature: getWrittenContentDiskSignature(opened.content)
  })
  expect(saved.ok).toBe(true)
  const reopened = JSON.parse((await readLocalFileContent(notebookPath)).content)
  const expected = JSON.parse(content)
  expected.cells[0].source = ['train(epochs=2)']
  expect(reopened).toEqual(expected)
})
