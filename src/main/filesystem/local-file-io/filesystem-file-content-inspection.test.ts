import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NOTEBOOK_FILE_BYTES } from '../../../shared/editor/notebooks/notebook-size-limits'
import { BINARY_PROBE_BYTES } from '../../../shared/file-preview/binary-buffer'
import {
  MAX_PREVIEWABLE_BINARY_SIZE,
  MAX_TEXT_FILE_SIZE,
  readLocalFileContent
} from './filesystem-file-content-inspection'

describe('readLocalFileContent size limits', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-notebook-limit-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('reads a notebook past the text file limit only for a reader that opts in', async () => {
    const text = Buffer.alloc(MAX_TEXT_FILE_SIZE + 1, ' ')
    const notebook = path.join(dir, 'big.IPYNB')
    const json = path.join(dir, 'big.json')
    await writeFile(notebook, text)
    await writeFile(json, text)
    const opted = { notebookLimit: true }
    expect((await readLocalFileContent(notebook, opted)).content).toHaveLength(text.length)
    // A plain read (every other fs:readFile caller) and any other text file keep 50 MB.
    await expect(readLocalFileContent(notebook)).rejects.toThrow(/File too large.*50\.0 MB limit/)
    await expect(readLocalFileContent(json, opted)).rejects.toThrow(
      /File too large.*50\.0 MB limit/
    )
  })

  it('names a binary past the text limit as binary rather than refusing it as text', async () => {
    // Why: a bytes custom editor reads up to 64 MiB itself, but only once this read calls the file binary.
    const deck = path.join(dir, 'deck.pptx')
    await writeFile(deck, '')
    await truncate(deck, MAX_TEXT_FILE_SIZE + 1)
    await expect(readLocalFileContent(deck)).resolves.toEqual({ content: '', isBinary: true })
    // Images and PDFs are sent whole as base64, so they keep their limit.
    const image = path.join(dir, 'big.png')
    await writeFile(image, '')
    await truncate(image, MAX_PREVIEWABLE_BINARY_SIZE + 1)
    await expect(readLocalFileContent(image)).rejects.toThrow(/File too large.*50\.0 MB limit/)
  })

  it('refuses a notebook past the notebook limit', async () => {
    const notebook = path.join(dir, 'huge.ipynb')
    // A text head: an all-NUL sparse file is binary, and a binary has no text limit.
    await writeFile(notebook, ' '.repeat(BINARY_PROBE_BYTES))
    await truncate(notebook, MAX_NOTEBOOK_FILE_BYTES + 1)
    await expect(readLocalFileContent(notebook, { notebookLimit: true })).rejects.toThrow(
      /File too large.*128\.0 MB limit/
    )
  })
})
