import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createBlockingAncestorFinder,
  refuseIgnoredBlockingAncestors
} from './git-checkpoint-blocking-ancestor'

const execFileAsync = promisify(execFile)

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

const find = async (relPath: string, windowsGit = false) =>
  (await createBlockingAncestorFinder(root, undefined, windowsGit)(relPath))?.path ?? null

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
    const findWindows = createBlockingAncestorFinder(root, undefined, true)
    await expect(findWindows('link/file/leaf.txt')).resolves.toEqual({
      path: 'link/file',
      dirLink: 'link'
    })
    await expect(findWindows('real/file/leaf.txt')).resolves.toEqual({
      path: 'real/file',
      dirLink: null
    })
    await expect(findWindows('link/dir/missing.txt')).resolves.toBeNull()
  })

  // File symlinks need Developer Mode or admin on Windows; junctions above do not.
  it.skipIf(process.platform === 'win32')('reports a link to a file', async () => {
    await symlink(path.join(root, 'real', 'file'), path.join(root, 'filelink'))
    await expect(find('filelink/leaf.txt')).resolves.toBe('filelink')
  })
})

describe('refuseIgnoredBlockingAncestors', () => {
  beforeEach(async () => {
    await execFileAsync('git', ['init', '-q'], { cwd: root })
    await writeFile(path.join(root, '.gitignore'), 'file\n')
  })

  it('refuses an ignored blocking file', async () => {
    await expect(
      refuseIgnoredBlockingAncestors({ cwd: root }, [{ path: 'real/file', dirLink: null }])
    ).rejects.toThrow('ignored file "real/file" blocks a checkpoint directory')
  })

  // Git only unlinks a directory symlink, so the file behind it survives restore.
  it.skipIf(process.platform === 'win32')(
    'does not block a file behind a directory symlink',
    async () => {
      await symlink(path.join(root, 'real'), path.join(root, 'dirsymlink'), 'dir')
      await expect(
        refuseIgnoredBlockingAncestors({ cwd: root }, [
          { path: 'dirsymlink/file', dirLink: 'dirsymlink' }
        ])
      ).resolves.toEqual([])
      await expect(
        refuseIgnoredBlockingAncestors({ cwd: root }, [
          { path: 'dirsymlink/file', dirLink: 'dirsymlink' },
          { path: 'real/file', dirLink: null }
        ])
      ).rejects.toThrow('ignored file "real/file"')
    }
  )

  it('fails closed when check-ignore fails for another reason', async () => {
    await expect(
      refuseIgnoredBlockingAncestors({ cwd: root }, [
        { path: '../outside/file', dirLink: '../outside' }
      ])
    ).rejects.toThrow(/outside repository/)
  })
})
