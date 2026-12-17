import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  getDiskBaselineSignature,
  getRawBytesSignature
} from '../../../shared/file-write/disk-baseline-signature'
import { missingOrIdenticalPrecondition } from '../../../shared/file-write/file-write-disk-precondition'
import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'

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

it('guards a legacy-decoded file by its decoded baseline and requires conversion consent', async () => {
  const path = await scratchFile()
  const original = Buffer.from('2f2f20b2e2cad4d6d0cec40a', 'hex')
  await writeFile(path, original)
  const baseline = { expectedSignature: getDiskBaselineSignature('// 测试中文\n') }

  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', {
      ...baseline,
      requireLosslessUtf8: true
    })
  ).resolves.toEqual({ ok: false, diskConflict: 'not-utf8' })
  const unchanged = await readFile(path)
  expect(unchanged.length).toBe(original.length)
  expect(unchanged.equals(original)).toBe(true)

  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', baseline)
  ).resolves.toEqual({ ok: false, diskConflict: 'not-utf8' })
  const stillUnchanged = await readFile(path)
  expect(stillUnchanged.length).toBe(original.length)
  expect(stillUnchanged.equals(original)).toBe(true)

  // A supplied raw digest that disagrees refuses even though the decoded baseline matches.
  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', {
      ...baseline,
      allowLegacyConversion: true,
      expectedRawSignature: getRawBytesSignature(Buffer.from('2f2f20bcd70a', 'hex'))
    })
  ).resolves.toEqual({ ok: false, diskConflict: 'changed' })
  expect((await readFile(path)).equals(original)).toBe(true)

  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', {
      ...baseline,
      allowLegacyConversion: true
    })
  ).resolves.toEqual({ ok: true })
  expect(await readFile(path, 'utf8')).toBe('// 编辑\n')
})

it('converts a legacy file guarded by its lossy UTF-8 baseline only with consent', async () => {
  const path = await scratchFile()
  const original = Buffer.from('2f2f20b2e2cad4d6d0cec40a', 'hex')
  await writeFile(path, original)
  // A viewer that fell back to lossy UTF-8 (and diff tabs) sign the lossy text, not the decoded text.
  const baseline = { expectedSignature: getDiskBaselineSignature(original.toString('utf8')) }

  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', baseline)
  ).resolves.toEqual({ ok: false, diskConflict: 'not-utf8' })
  expect((await readFile(path)).equals(original)).toBe(true)

  // Consent alone cannot verify the original bytes, so an unverifiable baseline refuses as changed.
  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', {
      ...baseline,
      allowLegacyConversion: true
    })
  ).resolves.toEqual({ ok: false, diskConflict: 'changed' })
  expect((await readFile(path)).equals(original)).toBe(true)

  // A different GBK text can share the same lossy signature; the raw digest must catch it.
  await writeFile(path, Buffer.from('2f2f20b2e3cad4d6d0cec40a', 'hex'))
  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', {
      ...baseline,
      allowLegacyConversion: true,
      expectedRawSignature: getRawBytesSignature(original)
    })
  ).resolves.toEqual({ ok: false, diskConflict: 'changed' })

  await writeFile(path, original)
  await expect(
    writeLocalTextFileWithDiskPrecondition(path, '// 编辑\n', {
      ...baseline,
      allowLegacyConversion: true,
      expectedRawSignature: getRawBytesSignature(original)
    })
  ).resolves.toEqual({ ok: true })
  expect(await readFile(path, 'utf8')).toBe('// 编辑\n')
})
