import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
import { missingOrIdenticalPrecondition } from '../../../shared/file-write/file-write-disk-precondition'
import {
  checkLocalDiskWritePrecondition,
  writeLocalTextFileWithDiskPrecondition
} from './local-disk-write-precondition'
import { diskSignatureOfUtf8 } from './utf8-disk-signature'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function scratchFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-guarded-create-'))
  directories.push(dir)
  return join(dir, 'run.sh')
}

it.skipIf(process.platform === 'win32')(
  'recreates a missing file with its mode, including bits the umask trims',
  async () => {
    const path = await scratchFile()

    const result = await writeLocalTextFileWithDiskPrecondition(
      path,
      'echo hi\n',
      missingOrIdenticalPrecondition('echo hi\n', 0o777)
    )

    expect(result).toEqual({ ok: true })
    expect(await readFile(path, 'utf8')).toBe('echo hi\n')
    expect((await stat(path)).mode & 0o777).toBe(0o777)
  }
)

const UTF16_TEXT = 'flask==3.1.0\r\n中文\n'

const utf16Bytes = (text: string): Buffer => Buffer.from(`﻿${text}`, 'utf16le')

it.each(['', 'hello'])(
  'does not replace an existing UTF-16 file on guarded create/restore (%j)',
  async (text) => {
    const path = await scratchFile()
    const existing = utf16Bytes(text)
    await writeFile(path, existing)

    const result = await writeLocalTextFileWithDiskPrecondition(
      path,
      text,
      missingOrIdenticalPrecondition(text)
    )

    expect(result).toEqual({ ok: false, diskConflict: 'changed' })
    const actual = await readFile(path)
    expect(actual.length).toBe(existing.length)
    expect(actual.equals(existing)).toBe(true)
  }
)

async function utf16File(text = UTF16_TEXT): Promise<string> {
  const path = await scratchFile()
  await writeFile(path, utf16Bytes(text))
  return path
}

it('refuses a lossless save over UTF-16 text instead of reporting a disk change', async () => {
  const path = await utf16File()
  const baseline = getDiskBaselineSignature(UTF16_TEXT)

  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: baseline,
        expectedSignatureKind: 'decoded-text',
        requireLosslessUtf8: true
      },
      'flask==3.2.0\r\n'
    )
  ).resolves.toBe('not-utf8')
  // Convert is explicit consent to replace the encoding, and the text still matches the baseline.
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: baseline,
        expectedSignatureKind: 'decoded-text',
        requireLosslessUtf8: false
      },
      'flask==3.2.0\r\n'
    )
  ).resolves.toBeNull()
})

it('accepts the raw-byte baseline a diff tab stamps', async () => {
  const path = await utf16File()
  const baseline = await diskSignatureOfUtf8(utf16Bytes(UTF16_TEXT))

  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: baseline,
        expectedSignatureKind: 'raw-bytes',
        requireLosslessUtf8: true
      },
      'flask==3.2.0\r\n'
    )
  ).resolves.toBe('not-utf8')
})

it('keeps raw-byte and decoded UTF-16 baselines distinct', async () => {
  const path = await scratchFile()
  const original = utf16Bytes('中')
  // The raw bytes read as UTF-8 are the same text a replacement UTF-16 file can decode to.
  const replacementText = original.toString('utf8')
  const rawBaseline = await diskSignatureOfUtf8(original)
  expect(rawBaseline).toBe(getDiskBaselineSignature(replacementText))

  const replacement = utf16Bytes(replacementText)
  await writeFile(path, replacement)
  // Older clients send no signature kind; they baselined the raw bytes as UTF-8.
  await expect(
    writeLocalTextFileWithDiskPrecondition(path, 'edited\n', {
      expectedSignature: rawBaseline,
      requireLosslessUtf8: false
    })
  ).resolves.toEqual({ ok: false, diskConflict: 'changed' })
  const actual = await readFile(path)
  expect(actual.length).toBe(replacement.length)
  expect(actual.equals(replacement)).toBe(true)
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: rawBaseline,
        expectedSignatureKind: 'raw-bytes',
        requireLosslessUtf8: false
      },
      'edited\n'
    )
  ).resolves.toBe('changed')
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: rawBaseline,
        expectedSignatureKind: 'raw-bytes',
        requireLosslessUtf8: true
      },
      'edited\n'
    )
  ).resolves.toBe('changed')

  // The same bytes do match a decoded-text baseline, so the representation must decide.
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: getDiskBaselineSignature(replacementText),
        expectedSignatureKind: 'decoded-text',
        requireLosslessUtf8: false
      },
      'edited\n'
    )
  ).resolves.toBeNull()
  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: getDiskBaselineSignature(replacementText),
        expectedSignatureKind: 'decoded-text',
        requireLosslessUtf8: true
      },
      'edited\n'
    )
  ).resolves.toBe('not-utf8')
})

it('reports a change when the UTF-16 text differs from the baseline', async () => {
  const path = await utf16File()

  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        // Same length as the file, so only the text signature can tell them apart.
        expectedSignature: getDiskBaselineSignature('flask==9.9.9\r\n中文\n'),
        expectedSignatureKind: 'decoded-text',
        requireLosslessUtf8: false
      },
      'flask==3.2.0\r\n'
    )
  ).resolves.toBe('changed')
})

it('refuses a lossless save over UTF-16BE text', async () => {
  const path = await scratchFile()
  const bytes = utf16Bytes(UTF16_TEXT)
  bytes.swap16()
  await writeFile(path, bytes)

  await expect(
    checkLocalDiskWritePrecondition(
      path,
      {
        expectedSignature: getDiskBaselineSignature(UTF16_TEXT),
        expectedSignatureKind: 'decoded-text',
        requireLosslessUtf8: true
      },
      'flask==3.2.0\r\n'
    )
  ).resolves.toBe('not-utf8')
})
