import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { afterEach, expect, it } from 'vitest'
import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'

const directories: string[] = []

afterEach(async () => {
  await Promise.all(directories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function scratchFile(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-failed-save-'))
  directories.push(dir)
  return join(dir, 'notes.md')
}

it('keeps a file replaced between the baseline check and the text write', async () => {
  const path = await scratchFile()
  await writeFile(path, 'old')
  await writeFile(`${path}.new`, 'new')

  const result = await writeLocalTextFileWithDiskPrecondition(
    path,
    'draft',
    { expectedSignature: getDiskBaselineSignature('old') },
    () => rename(`${path}.new`, path)
  )

  expect(result).toEqual({ ok: false, diskConflict: 'changed' })
  expect(await readFile(path, 'utf8')).toBe('new')
})

const SAVE_IN_CHILD = `
  import { getDiskBaselineSignature } from '../../../shared/file-write/disk-baseline-signature'
  import { writeLocalTextFileWithDiskPrecondition } from './local-disk-write-precondition'
  const [path, oldText, newText] = process.argv.slice(2)
  writeLocalTextFileWithDiskPrecondition(path, newText, {
    expectedSignature: getDiskBaselineSignature(oldText)
  }).then(
    (result) => process.stdout.write(JSON.stringify(result)),
    (error) => process.stdout.write(error.code)
  )
`

// A file size limit makes the real write fail part way, like a full disk; Windows has none.
it.skipIf(process.platform === 'win32').each([
  { change: 'grows', oldLines: 100, newLines: 2000 },
  { change: 'keeps its length', oldLines: 2000, newLines: 2000 }
])(
  'keeps the old text when a write fails part way and the file $change, so the same save works later',
  async ({ oldLines, newLines }) => {
    const path = await scratchFile()
    const script = `${path}.cjs`
    const oldText = 'old line\n'.repeat(oldLines)
    const newText = 'new line\n'.repeat(newLines)
    await writeFile(path, oldText)
    await build({
      stdin: { contents: SAVE_IN_CHILD, resolveDir: __dirname, loader: 'ts' },
      outfile: script,
      bundle: true,
      platform: 'node'
    })

    const limited = await promisify(execFile)('sh', [
      '-c',
      'trap "" XFSZ; ulimit -f 8; exec "$@"',
      'sh',
      process.execPath,
      script,
      path,
      oldText,
      newText
    ])

    expect(limited.stdout).toBe('EFBIG')
    expect(await readFile(path, 'utf8')).toBe(oldText)
    expect(
      await writeLocalTextFileWithDiskPrecondition(path, newText, {
        expectedSignature: getDiskBaselineSignature(oldText)
      })
    ).toEqual({ ok: true })
    expect(await readFile(path, 'utf8')).toBe(newText)
  }
)
