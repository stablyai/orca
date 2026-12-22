import { chmod, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeReadonlyTree } from './remove-readonly-tree'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-remove-readonly-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeReadonlyTree(root).catch(() => undefined)))
})

describe('removeReadonlyTree', () => {
  it('removes a read-only staging tree (0555 directories, 0444 files)', async () => {
    const root = await makeRoot()
    const tree = join(root, 'run-abc', '.tmpXXXX', 'dst', 'skill', 'ro')
    await mkdir(tree, { recursive: true })
    await writeFile(join(tree, 'CUSTOM.md'), '# custom')
    await chmod(join(tree, 'CUSTOM.md'), 0o444)
    await chmod(tree, 0o555)
    await chmod(join(tree, '..'), 0o555)

    await removeReadonlyTree(join(root, 'run-abc'))

    await expect(stat(join(root, 'run-abc'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('removes deeply nested read-only directories', async () => {
    const root = await makeRoot()
    const deep = join(root, 'a', 'b', 'c', 'd')
    await mkdir(deep, { recursive: true })
    await writeFile(join(deep, 'keep.txt'), 'x')
    for (const dir of [deep, join(root, 'a', 'b', 'c'), join(root, 'a', 'b'), join(root, 'a')]) {
      await chmod(dir, 0o555)
    }

    await removeReadonlyTree(root)

    await expect(stat(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform === 'win32')(
    'unlinks symlinks without removing their targets',
    async () => {
      const root = await makeRoot()
      const outside = await makeRoot()
      const target = join(outside, 'target.txt')
      await writeFile(target, 'target')
      await symlink(outside, join(root, 'link-dir'))
      await symlink(target, join(root, 'link-file'))

      await removeReadonlyTree(root)

      await expect(readFile(target, 'utf8')).resolves.toBe('target')
      await expect(stat(outside)).resolves.toBeDefined()
    }
  )

  it('resolves when the path does not exist (force semantics)', async () => {
    await expect(
      removeReadonlyTree(join(tmpdir(), `orca-does-not-exist-${Date.now()}`))
    ).resolves.toBeUndefined()
  })

  it('removes a single read-only file', async () => {
    const root = await makeRoot()
    const file = join(root, 'readonly.txt')
    await writeFile(file, 'data')
    await chmod(file, 0o444)

    await removeReadonlyTree(file)

    await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('tolerates two concurrent sweeps removing the same tree', async () => {
    const root = await makeRoot()
    const ro = join(root, 'nested', 'ro')
    await mkdir(ro, { recursive: true })
    await writeFile(join(ro, 'f.txt'), 'x')
    await chmod(ro, 0o555)

    await expect(
      Promise.all([removeReadonlyTree(root), removeReadonlyTree(root)])
    ).resolves.toBeDefined()
    await expect(stat(root)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.skipIf(process.platform === 'win32')(
    'does not descend into a directory entry that is a symlink at removal time',
    async () => {
      const root = await makeRoot()
      const outside = await makeRoot()
      await writeFile(join(outside, 'keep.txt'), 'keep')
      // A real directory name whose contents are irrelevant: the entry is a link.
      await symlink(outside, join(root, 'stage'))

      await removeReadonlyTree(root)

      await expect(readFile(join(outside, 'keep.txt'), 'utf8')).resolves.toBe('keep')
    }
  )
})
