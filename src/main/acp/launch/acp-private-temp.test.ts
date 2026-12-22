import { chmod, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { removeReadonlyTree } from '../../filesystem/remove-readonly-tree'
import { acpRunFolder } from './acp-private-temp'

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-acp-private-temp-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => removeReadonlyTree(root).catch(() => undefined)))
})

describe('acpRunFolder removal', () => {
  it('removes a run folder containing read-only staged directories', async () => {
    const root = await makeRoot()
    const folder = await acpRunFolder(root)

    const readOnlyDir = join(folder.path, '.tmp', 'dst', 'skill', 'ro')
    await mkdir(readOnlyDir, { recursive: true })
    await writeFile(join(readOnlyDir, 'keep.txt'), 'keep')
    await chmod(join(readOnlyDir, 'keep.txt'), 0o444)
    await chmod(readOnlyDir, 0o555)

    await folder.remove()

    await expect(stat(folder.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('treats removing an already-gone folder as success', async () => {
    const root = await makeRoot()
    const folder = await acpRunFolder(root)

    await removeReadonlyTree(folder.path)

    await expect(folder.remove()).resolves.toBeUndefined()
  })
})
