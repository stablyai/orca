import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { terminalOpenedDocuments } from './terminal-opened-documents'

let base: string

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'orca-opened-docs-'))
  await mkdir(join(base, 'worktree', 'out'), { recursive: true })
  await mkdir(join(base, 'outside'))
  await writeFile(join(base, 'worktree', 'out', 'shot.png'), 'png')
  await writeFile(join(base, 'worktree', 'notes.md'), 'md')
  await writeFile(join(base, 'outside', 'secret.pdf'), 'pdf')
  await mkdir(join(base, 'worktree', 'folder.html'))
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('terminalOpenedDocuments', () => {
  it('announces only previewable files inside the worktree', async () => {
    const worktree = join(base, 'worktree')
    const documents = await terminalOpenedDocuments(worktree, [
      join(worktree, 'out', 'shot.png'),
      join(worktree, 'out', '..', 'out', 'shot.png'),
      join(worktree, 'notes.md'),
      join(base, 'outside', 'secret.pdf'),
      join(worktree, 'folder.html'),
      join(worktree, 'missing.mp4'),
      'out/shot.png'
    ])

    expect(documents).toEqual([{ relativePath: 'out/shot.png', kind: 'image' }])
  })

  // Windows refuses unprivileged symlinks unless Developer Mode is on.
  it.skipIf(process.platform === 'win32')(
    'judges a symlink by the real path it points to',
    async () => {
      const worktree = join(base, 'worktree')
      await symlink(join(base, 'outside', 'secret.pdf'), join(worktree, 'escape.pdf'))
      await symlink(join(worktree, 'out', 'shot.png'), join(base, 'outside', 'link-in.png'))

      const documents = await terminalOpenedDocuments(worktree, [
        join(worktree, 'escape.pdf'),
        join(base, 'outside', 'link-in.png')
      ])

      // The escaping link is dropped; the outside link resolves to the worktree file it names.
      expect(documents).toEqual([{ relativePath: 'out/shot.png', kind: 'image' }])
    }
  )
})
