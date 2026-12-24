import { mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { MAX_NOTEBOOK_FILE_BYTES } from '../../../shared/editor/notebooks/notebook-size-limits'
import { MAX_TEXT_FILE_SIZE, readLocalFileContent } from './filesystem-file-content-inspection'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'
import { diskSignatureOfUtf8 } from './utf8-disk-signature'

describe('readLocalFileContent', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'orca-notebook-limit-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('only opens strict Chinese legacy text as a read-only preview', async () => {
    const file = path.join(dir, 'main.c')
    const open = async (bytes: Buffer) => {
      await writeFile(file, bytes)
      return readLocalFileContent(file, { viewer: true })
    }

    expect(await open(Buffer.from('// 中文'))).toEqual({ content: '// 中文', isBinary: false })
    expect(await open(Buffer.from('\uFEFF中文\uFFFD'))).toEqual({
      content: '\uFEFF中文\uFFFD',
      isBinary: false
    })
    expect(await open(Buffer.from('d6d0cec400', 'hex'))).toEqual({ content: '', isBinary: true })
    expect(await open(Buffer.from('81828384', 'hex'))).toEqual({
      content: '����',
      isBinary: false
    })
    expect(await open(Buffer.from('d6d0cec401', 'hex'))).toEqual({
      content: '����\x01',
      isBinary: false
    })
    expect(await open(Buffer.from('2f2f20d6d0cec49534b2350a', 'hex'))).toEqual({
      content: '// 中文𠮷\n',
      isBinary: false,
      readOnly: true,
      readOnlyEncoding: 'gb18030',
      utf8DiskSignature: getDiskBaselineSignature(
        Buffer.from('2f2f20d6d0cec49534b2350a', 'hex').toString('utf8')
      )
    })
  })

  it('never authorizes a UTF-8 write with a GBK preview as the disk baseline', async () => {
    const file = path.join(dir, 'main.c')
    const bytes = Buffer.from('2f2f20b2e2cad4d6d0cec40a', 'hex')
    await writeFile(file, bytes)
    const preview = await readLocalFileContent(file, { viewer: true })
    const result = await writeLocalTextFileWithDiskPrecondition(file, '// edited\n', {
      expectedSignature: getDiskBaselineSignature(preview.content)
    })
    expect(result.ok).toBe(false)
    const saved = await readFile(file)
    expect(saved).toHaveLength(bytes.length)
    expect(saved.equals(bytes)).toBe(true)
    expect(preview.content).toBe('// 测试中文\n')
    expect(preview.readOnly).toBe(true)
    // Watcher reloads compare against the UTF-8 read, so unchanged bytes must match the baseline.
    expect(preview.utf8DiskSignature).toBe(await diskSignatureOfUtf8(bytes))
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
