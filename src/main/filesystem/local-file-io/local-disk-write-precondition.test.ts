import { link, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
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

it('refuses a save when a verified alias switches between files with identical content', async () => {
  const source = await scratchFile()
  const alias = `${source}.alias`
  const other = `${source}.other`
  const attach = process.platform === 'win32' ? link : symlink
  await writeFile(source, 'original')
  await writeFile(other, 'original')
  await attach(source, alias)
  const { dev, ino } = await stat(alias, { bigint: true })
  const result = await writeLocalTextFileWithDiskPrecondition(
    alias,
    'draft',
    {
      expectedSignature: getDiskBaselineSignature('original'),
      expectedFileIdentity: `${dev}:${ino}`
    },
    async () => {
      await rm(alias)
      await attach(other, alias)
    }
  )
  expect(result).toEqual({ ok: false, diskConflict: 'changed' })
  expect(await readFile(other, 'utf8')).toBe('original')
  expect(await readFile(source, 'utf8')).toBe('original')
})
