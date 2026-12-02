import { access, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { matchesListedFilePath, resolveListedGitFilePath } from './listed-git-file-path'

it('resolves Git’s composed path only when it names the listed file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-listed-git-path-'))
  const composed = '회의/café.md'
  const listed = '회의/café.md'.normalize('NFD')
  const fs = {
    readDir: async ({ dirPath }: { dirPath: string }) =>
      (await readdir(dirPath, { withFileTypes: true })).map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        isSymlink: entry.isSymbolicLink()
      })),
    pathExists: async ({ filePath }: { filePath: string }) =>
      access(filePath).then(
        () => true,
        () => false
      )
  }
  try {
    await mkdir(join(root, '회의'.normalize('NFD')))
    await writeFile(join(root, listed), 'Explorer file')

    if (process.platform === 'darwin') {
      expect(await resolveListedGitFilePath(fs, root, composed)).toBe(listed)
      expect(await matchesListedFilePath(fs, join(root, listed), join(root, composed))).toBe(true)
    } else {
      expect(await resolveListedGitFilePath(fs, root, composed)).toBe(composed)
      await mkdir(join(root, '회의'))
      await writeFile(join(root, composed), 'A separate file')
      expect(await resolveListedGitFilePath(fs, root, composed)).toBe(composed)
      expect(await matchesListedFilePath(fs, join(root, listed), join(root, composed))).toBe(false)
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
