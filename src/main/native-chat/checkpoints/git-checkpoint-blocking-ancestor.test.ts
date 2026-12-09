import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findBlockingAncestor } from './git-checkpoint-blocking-ancestor'

let root = ''

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-ckpt-ancestor-')))
  await mkdir(path.join(root, 'real', 'dir'), { recursive: true })
  await writeFile(path.join(root, 'real', 'file'), 'x')
  await symlink(path.join(root, 'real'), path.join(root, 'link'), 'junction')
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

const find = (relPath: string, windowsGit = false) =>
  findBlockingAncestor(root, relPath, undefined, windowsGit, new Map())

describe('findBlockingAncestor', () => {
  it('reports a file that sits where a checkpoint directory belongs', async () => {
    await expect(find('real/file/leaf.txt')).resolves.toBe('real/file')
  })

  it('does not block a missing file under real or linked directories', async () => {
    await expect(find('real/dir/missing.txt')).resolves.toBeNull()
    await expect(find('gone/deeper/missing.txt')).resolves.toBeNull()
    await expect(find('link/dir/missing.txt')).resolves.toBeNull()
  })

  it('reports the link itself when a file sits below a directory link', async () => {
    await expect(find('link/file/leaf.txt')).resolves.toBe('link')
  })

  // Git for Windows treats a junction as a directory and deletes the file behind it.
  it('reports the file behind a directory link for Git for Windows', async () => {
    await expect(find('link/file/leaf.txt', true)).resolves.toBe('link/file')
    await expect(find('link/dir/missing.txt', true)).resolves.toBeNull()
  })

  // File symlinks need Developer Mode or admin on Windows; junctions above do not.
  it.skipIf(process.platform === 'win32')('reports a link to a file', async () => {
    await symlink(path.join(root, 'real', 'file'), path.join(root, 'filelink'))
    await expect(find('filelink/leaf.txt')).resolves.toBe('filelink')
  })
})
