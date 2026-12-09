import { constants } from 'node:fs'
import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { importOneSource } from './filesystem-import-local'

let root = ''

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-import-permissions-'))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('importOneSource permissions', () => {
  it.each(['file', 'directory'] as const)(
    'keeps a script executable when importing a %s',
    async (kind) => {
      const sourceDir = join(root, 'source')
      const destinationDir = join(root, 'project')
      await mkdir(sourceDir)
      await mkdir(destinationDir)
      const script = '#!/bin/sh\nprintf imported\n'
      await writeFile(join(sourceDir, 'build.sh'), script)
      await chmod(join(sourceDir, 'build.sh'), 0o755)
      await writeFile(join(sourceDir, 'notes.txt'), 'ordinary text\n')
      await chmod(join(sourceDir, 'notes.txt'), 0o644)

      const result = await importOneSource(
        kind === 'file' ? join(sourceDir, 'build.sh') : sourceDir,
        destinationDir,
        new Set()
      )

      expect(result.status).toBe('imported')
      const importedDir = kind === 'file' ? destinationDir : join(destinationDir, 'source')
      const importedScript = join(importedDir, 'build.sh')
      expect(await readFile(importedScript, 'utf8')).toBe(script)
      await expect(access(importedScript, constants.X_OK)).resolves.toBeUndefined()
      if (kind === 'directory') {
        const ordinary = join(importedDir, 'notes.txt')
        expect(await readFile(ordinary, 'utf8')).toBe('ordinary text\n')
        expect((await stat(ordinary)).mode & 0o111).toBe(0)
      }
    }
  )
})
