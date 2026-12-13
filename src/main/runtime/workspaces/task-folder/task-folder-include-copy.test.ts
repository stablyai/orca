import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyWorktreeIncludedFiles } from './task-folder-include-copy'

const tempDirs: string[] = []
// Windows cannot create a file name with a literal backslash, so this fixture is POSIX-only.
const skipOnWindows = process.platform === 'win32'

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('copyWorktreeIncludedFiles', () => {
  it.skipIf(skipOnWindows)(
    'copies a POSIX include path whose name contains a literal backslash',
    async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-include-'))
      tempDirs.push(root)
      const source = path.join(root, 'source')
      const checkout = path.join(root, 'checkout')
      await fs.mkdir(source, { recursive: true })
      await fs.mkdir(checkout, { recursive: true })
      await fs.writeFile(path.join(source, 'secrets\\prod.env'), 'TOKEN=1', 'utf8')

      const copied = await copyWorktreeIncludedFiles(source, checkout, ['secrets\\prod.env'])

      expect(copied).toEqual(['secrets\\prod.env'])
      await expect(fs.readFile(path.join(checkout, 'secrets\\prod.env'), 'utf8')).resolves.toBe(
        'TOKEN=1'
      )
    }
  )
})
