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

  it('reads a notebook past the text file limit, but not other text that size', async () => {
    const text = Buffer.alloc(MAX_TEXT_FILE_SIZE + 1, ' ')
    const notebook = path.join(dir, 'big.IPYNB')
    const json = path.join(dir, 'big.json')
    await writeFile(notebook, text)
    await writeFile(json, text)
    expect((await readLocalFileContent(notebook)).content).toHaveLength(MAX_TEXT_FILE_SIZE + 1)
    await expect(readLocalFileContent(json)).rejects.toThrow(/File too large.*50MB limit/)
  })

  it('refuses a notebook past the notebook limit', async () => {
    const notebook = path.join(dir, 'huge.ipynb')
    await writeFile(notebook, '')
    await truncate(notebook, MAX_NOTEBOOK_FILE_BYTES + 1)
    await expect(readLocalFileContent(notebook)).rejects.toThrow(/File too large.*128MB limit/)
  })
})
