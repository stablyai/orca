import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
import { missingOrIdenticalPrecondition } from '../../../shared/file-write/file-write-disk-precondition'
import { readLocalFileContent } from './filesystem-file-content-inspection'
import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'

let directory: string
let path: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-utf16-save-'))
  path = join(directory, 'requirement.txt')
})

afterEach(() => rm(directory, { recursive: true, force: true }))

const utf16le = (text: string): Buffer => Buffer.from(`\uFEFF${text}`, 'utf16le')
const utf16be = (text: string): Buffer => utf16le(text).swap16()

it.each([
  ['UTF-16LE', utf16le, 'flask==3.1.0\r\n中文🧪\n'],
  ['UTF-16BE', utf16be, 'flask==3.1.0\r\n中文🧪\n'],
  ['UTF-16LE past the binary probe', utf16le, 'flask==3.1.0\r\n'.repeat(1024)],
  ['a BOM alone', utf16le, ''],
  ['one character', utf16be, 'a']
])('edits %s and replaces it only on conversion consent', async (_name, encode, text) => {
  const stored = encode(text)
  await writeFile(path, stored)
  expect(await readLocalFileContent(path, { decodeUtf16Bom: true })).toEqual({
    content: text,
    isBinary: false,
    diskSignature: getDiskBaselineSignature(text)
  })
  const baseline = { expectedSignature: getDiskBaselineSignature(text), decodeUtf16Bom: true }

  expect(
    await writeLocalTextFileWithDiskPrecondition(path, 'edited\n', {
      ...baseline,
      requireLosslessUtf8: true
    })
  ).toEqual({ ok: false, diskConflict: 'not-utf8' })
  expect(await readFile(path, 'hex')).toBe(stored.toString('hex'))

  const changed = encode(`${text}!`)
  await writeFile(path, changed)
  expect(await writeLocalTextFileWithDiskPrecondition(path, 'edited\n', baseline)).toEqual({
    ok: false,
    diskConflict: 'changed'
  })
  expect(await readFile(path, 'hex')).toBe(changed.toString('hex'))

  await writeFile(path, stored)
  expect(await writeLocalTextFileWithDiskPrecondition(path, 'edited\n', baseline)).toEqual({
    ok: true
  })
  expect(await readFile(path, 'utf8')).toBe('edited\n')
})

it.each(['', 'hello'])('never recreates %j over a UTF-16 file with that text', async (text) => {
  const stored = utf16le(text)
  await writeFile(path, stored)
  expect(
    await writeLocalTextFileWithDiskPrecondition(path, text, missingOrIdenticalPrecondition(text))
  ).toEqual({ ok: false, diskConflict: 'changed' })
  expect(await readFile(path, 'hex')).toBe(stored.toString('hex'))
})
