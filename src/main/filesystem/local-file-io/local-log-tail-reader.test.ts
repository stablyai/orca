import { appendFile, mkdtemp, rename, rm, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { readLocalLogSnapshot } from './filesystem-file-content-inspection'
import { readLocalLogTailRange } from './local-log-tail-reader'

const tempPaths: string[] = []

async function makeLog(content: string | Buffer): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'orca-local-log-tail-'))
  tempPaths.push(directory)
  const filePath = join(directory, 'session.jsonl')
  await writeFile(filePath, content)
  return filePath
}

afterEach(async () => {
  await Promise.all(tempPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('readLocalLogTailRange', () => {
  it('reads only the requested appended range', async () => {
    const filePath = await makeLog('first\nsecond\n')
    const result = await readLocalLogTailRange(filePath, Buffer.byteLength('first\n'))

    expect(Buffer.from(result.contentBase64, 'base64').toString('utf8')).toBe('second\n')
    expect(result.nextByteOffset).toBe(Buffer.byteLength('first\nsecond\n'))
    expect(result.hasMore).toBe(false)
    expect(result.reset).toBe(false)
  })

  it('reads on from a snapshot whose text holds a cut-off character', async () => {
    const filePath = await makeLog(Buffer.from('cut off: \xe9\x9b\nunfinished', 'latin1'))
    const { completeLinesBytes } = await readLocalLogSnapshot(filePath)

    const result = await readLocalLogTailRange(filePath, completeLinesBytes!)
    expect(Buffer.from(result.contentBase64, 'base64').toString('utf8')).toBe('unfinished')
  })

  it('requests a reset after truncation', async () => {
    const filePath = await makeLog('first\nsecond\n')
    const initial = await readLocalLogTailRange(filePath, 0)
    await truncate(filePath, 2)

    const result = await readLocalLogTailRange(
      filePath,
      initial.nextByteOffset,
      initial.fileIdentity
    )
    expect(result.reset).toBe(true)
    expect(result.nextByteOffset).toBe(0)
    expect(result.fileSize).toBe(2)
  })

  it('requests a reset when the same file is rewritten longer, and not after a plain append', async () => {
    const filePath = await makeLog('first\nsecond\n')
    const initial = await readLocalLogTailRange(filePath, 0)
    const readOn = () =>
      readLocalLogTailRange(filePath, initial.nextByteOffset, initial.fileIdentity, initial.tail)

    await appendFile(filePath, 'third\n')
    expect((await readOn()).reset).toBe(false)

    await writeFile(filePath, 'compacted summary\nnew question\n')
    expect((await readOn()).reset).toBe(true)
  })

  it('requests a reset when the file is atomically replaced', async () => {
    const filePath = await makeLog('old\n')
    const initial = await readLocalLogTailRange(filePath, 0)
    const replacement = `${filePath}.next`
    await writeFile(replacement, 'new and longer\n')
    await rename(replacement, filePath)

    const result = await readLocalLogTailRange(
      filePath,
      initial.nextByteOffset,
      initial.fileIdentity
    )
    expect(result.reset).toBe(true)
    expect(result.fileIdentity).not.toBe(initial.fileIdentity)
  })
})
