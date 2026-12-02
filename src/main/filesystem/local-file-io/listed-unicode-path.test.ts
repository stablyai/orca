import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { resolveListedUnicodeRelativePath } from './listed-unicode-path'

it.runIf(process.platform === 'darwin')(
  'returns the stored Unicode spelling of an existing file',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-listed-unicode-path-'))
    const listed = '회의/café.md'.normalize('NFD')
    const requested = join(root, '회의/café.md')
    try {
      await mkdir(join(root, '회의'.normalize('NFD')))
      await writeFile(join(root, listed), 'Listed file')
      expect(
        await resolveListedUnicodeRelativePath(root, requested, await realpath(requested), realpath)
      ).toBe(listed)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.runIf(process.platform === 'linux')(
  'keeps a distinct symlink named with another Unicode spelling',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-listed-unicode-link-'))
    const file = join(root, 'café.md'.normalize('NFD'))
    const link = join(root, 'café.md')
    try {
      await writeFile(file, 'Separate entry')
      await symlink(file, link)
      expect(
        await resolveListedUnicodeRelativePath(root, link, await realpath(link), realpath)
      ).toBeUndefined()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }
)
