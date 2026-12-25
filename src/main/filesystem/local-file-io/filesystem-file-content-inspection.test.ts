import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NOTEBOOK_FILE_BYTES } from '../../../shared/editor/notebooks/notebook-size-limits'
import { MAX_TEXT_FILE_SIZE, readLocalFileContent } from './filesystem-file-content-inspection'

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

  it('refuses a notebook past the notebook limit', async () => {
    const notebook = path.join(dir, 'huge.ipynb')
    await writeFile(notebook, ' '.repeat(8192))
    await truncate(notebook, MAX_NOTEBOOK_FILE_BYTES + 1)
    await expect(readLocalFileContent(notebook, { notebookLimit: true })).rejects.toThrow(
      /File too large.*128\.0 MB limit/
    )
  })

  it('classifies a large NUL-prefixed binary instead of refusing it at the text limit', async () => {
    const binary = path.join(dir, 'deck.pptx')
    await writeFile(binary, '')
    await truncate(binary, MAX_TEXT_FILE_SIZE + 1)
    expect((await readLocalFileContent(binary)).isBinary).toBe(true)
  })
})
