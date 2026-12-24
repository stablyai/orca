import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { importOneSource } from './filesystem-import-local'

let root: string | null = null

afterEach(async () => {
  if (root) {
    await rm(root, { recursive: true, force: true })
    root = null
  }
})

describe('importOneSource execute permission', () => {
  it.skipIf(process.platform === 'win32')(
    'keeps an executable script runnable and a text file plain',
    async () => {
      root = await mkdtemp(join(tmpdir(), 'orca-import-exec-'))
      const destDir = join(root, 'dest')
      await mkdir(destDir)
      const script = join(root, 'build.sh')
      await writeFile(script, '#!/bin/sh\necho ok\n')
      await chmod(script, 0o755)
      const text = join(root, 'notes.txt')
      await writeFile(text, 'hello\n')
      await chmod(text, 0o444)

      const scriptResult = await importOneSource(script, destDir, new Set())
      const textResult = await importOneSource(text, destDir, new Set())

      expect(scriptResult.status).toBe('imported')
      expect(textResult.status).toBe('imported')
      expect((await stat(join(destDir, 'build.sh'))).mode & 0o100).toBe(0o100)
      expect((await stat(join(destDir, 'notes.txt'))).mode & 0o111).toBe(0)
      expect((await stat(join(destDir, 'notes.txt'))).mode & 0o200).toBe(0o200)
    }
  )
})
