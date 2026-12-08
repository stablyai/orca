import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { inputFile, workspacePath } from './run'

it('keeps workspace files inside the selected root across platforms and directory links', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-colab-files-'))
  try {
    const workspace = path.join(root, 'project')
    await mkdir(workspace)
    await writeFile(path.join(root, 'private.txt'), 'fixture')
    await symlink(root, path.join(workspace, 'linked'), 'junction')
    await expect(inputFile(workspace, 'linked/private.txt')).rejects.toThrow('inside the workspace')
    expect(() => workspacePath('outputs\\..\\private.txt')).toThrow()
    expect(() => workspacePath('C:\\private.txt')).toThrow()
    expect(workspacePath('data/test set.csv')).toBe('data/test set.csv')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
