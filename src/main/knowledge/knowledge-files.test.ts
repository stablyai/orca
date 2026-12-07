import { mkdtemp, mkdir, writeFile, link, symlink, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import { readKnowledgeFile } from './knowledge-files'

it('keeps knowledge reads inside a real root and rejects linked evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'orca-knowledge-read-'))
  try {
    const root = join(directory, 'vault')
    await mkdir(root)
    await writeFile(join(directory, 'outside.txt'), 'private outside data')
    await writeFile(join(root, 'source.txt'), 'retained source')
    expect((await readKnowledgeFile(root, 'source.txt', 100)).toString()).toBe('retained source')
    await expect(readKnowledgeFile(root, '../outside.txt', 100)).rejects.toThrow(
      'Unsafe knowledge path'
    )
    await symlink(join(directory, 'outside.txt'), join(root, 'linked.txt'))
    await expect(readKnowledgeFile(root, 'linked.txt', 100)).rejects.toThrow('regular files')
    await link(join(root, 'source.txt'), join(root, 'alias.txt'))
    await expect(readKnowledgeFile(root, 'source.txt', 100)).rejects.toThrow('hard links')
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
