import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { removeTreeWithReadOnlyFolders } from './read-only-tree-removal'

let base: string | undefined

afterEach(async () => {
  if (base) {
    await chmod(join(base, 'outside'), 0o700)
    await rm(base, { recursive: true, force: true })
    base = undefined
  }
})

// Root ignores folder permissions, and Windows has none.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'removes read-only folders without changing what a link in them points to',
  async () => {
    base = await mkdtemp(join(tmpdir(), 'orca-read-only-tree-'))
    const outside = join(base, 'outside')
    await mkdir(outside)
    await writeFile(join(outside, 'keep.txt'), 'keep')
    await chmod(outside, 0o555)
    const tree = join(base, 'tree')
    await mkdir(join(tree, 'staged', 'nested'), { recursive: true })
    await writeFile(join(tree, 'staged', 'nested', 'file'), 'x', { mode: 0o444 })
    await symlink(outside, join(tree, 'staged', 'link'))
    await chmod(join(tree, 'staged', 'nested'), 0o000)
    await chmod(join(tree, 'staged'), 0o555)

    await removeTreeWithReadOnlyFolders(tree)

    expect(existsSync(tree)).toBe(false)
    expect((await stat(outside)).mode & 0o777).toBe(0o555)
    expect(await readdir(outside)).toEqual(['keep.txt'])
  }
)
