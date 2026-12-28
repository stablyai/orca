import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'

const roots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('stamps the rewind start with the filesystem clock, not Date.now()', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const workspace = path.join(root, 'workspace')
  await mkdir(workspace)
  await writeFile(path.join(workspace, 'before.txt'), 'before')
  await writeFile(path.join(workspace, 'after.txt'), 'after')
  const editedAfterStart = new Date(Date.now() + 60_000)
  await utimes(path.join(workspace, 'after.txt'), editedAfterStart, editedAfterStart)
  // A system clock that lags the filesystem clock, as Date.now() does against NTFS file times.
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() - 1_000)

  const backup = await RawWorkspaceBackup.create(path.join(root, 'backups'), 'op')

  await expect(backup.moveOutPath(workspace, 'before.txt')).resolves.toBe('moved')
  await expect(backup.moveOutPath(workspace, 'after.txt')).resolves.toBe('changed')
})

// Creating a symlink on Windows needs extra permissions.
it.skipIf(process.platform === 'win32')(
  'does not delete a file through a symlinked folder when a rewind is rolled back',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
    roots.push(root)
    const workspace = path.join(root, 'workspace')
    const moved = path.join(workspace, 'manual', 'guide.txt')
    await mkdir(path.dirname(moved), { recursive: true })
    await writeFile(moved, 'guide\n')
    await symlink('manual', path.join(workspace, 'docs'))
    execFileSync('git', ['init', '--quiet'], { cwd: workspace })
    // The blob of 'guide\n': the moved file still has the checkpoint's content.
    const blobOid = execFileSync('git', ['hash-object', moved], { encoding: 'utf8' }).trim()

    const backup = await RawWorkspaceBackup.create(path.join(root, 'backups'), 'op')
    await backup.capturePath(workspace, 'docs/guide.txt', null, blobOid)

    await expect(backup.rollback()).resolves.toEqual({ failed: 0, errors: [] })
    expect(await readFile(moved, 'utf8')).toBe('guide\n')
  }
)

// Creating a symlink on Windows needs extra permissions.
it.skipIf(process.platform === 'win32')(
  'stops before the restore when a folder was replaced by a symlink after the backup',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
    roots.push(root)
    const workspace = path.join(root, 'workspace')
    await mkdir(path.join(workspace, 'manual', 'old'), { recursive: true })
    await symlink('old', path.join(workspace, 'manual', 'new'))
    await symlink('manual', path.join(workspace, 'backed-up'))

    const backup = await RawWorkspaceBackup.create(path.join(root, 'backups'), 'op')
    await backup.capturePath(workspace, 'backed-up/new/guide.txt')
    await expect(backup.verifyPreRestoreUnchanged()).resolves.toBeUndefined()

    await backup.capturePath(workspace, 'docs/guide.txt')
    await symlink('manual', path.join(workspace, 'docs'))
    await expect(backup.verifyPreRestoreUnchanged()).rejects.toThrow(/changed concurrently/)
  }
)
