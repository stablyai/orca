import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { inspectLinkedFile } from './linked-file-inspection'

const dirs: string[] = []

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

it('refuses regular files and missing paths when directoryOnly is set', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-inspect-dir-'))
  dirs.push(dir)
  const file = join(dir, 'report.pdf')
  writeFileSync(file, '%PDF-1.4')

  await expect(inspectLinkedFile(dir, { directoryOnly: true })).resolves.toBe('open')
  await expect(inspectLinkedFile(file, { directoryOnly: true })).resolves.toBe('not-directory')
  await expect(inspectLinkedFile(join(dir, 'missing'), { directoryOnly: true })).resolves.toBe(
    'not-directory'
  )
})
