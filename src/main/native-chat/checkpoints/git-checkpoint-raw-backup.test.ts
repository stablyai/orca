import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import {
  checkpointDirectorySuffix,
  hasStableFolderIdentity,
  verifyCheckpointDirectory
} from './git-checkpoint-directory'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'

const roots: string[] = []
const checkpointBlob = '61f429046c2578bdcf22fb3530be24f8c2bca3c4'

afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

it('recovers original bytes after Git goes offline but never through a redirected folder', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-')))
  roots.push(root)
  const gitDir = path.join(root, 'admin')
  await promisify(execFile)('git', ['init', '--quiet', '--separate-git-dir', gitDir, root])
  const api = path.join(root, 'api')
  const web = path.join(root, 'web')
  await mkdir(api)
  await mkdir(web)
  await writeFile(path.join(api, 'file'), 'api edits')
  await writeFile(path.join(web, 'file'), 'checkpoint')
  if (!(await hasStableFolderIdentity(await lstat(api, { bigint: true })))) {
    await expect(checkpointDirectorySuffix({ cwd: api })).rejects.toThrow(
      'Cannot verify the chat folder for file rewind.'
    )
    return
  }
  const ref = `refs/orca/test${await checkpointDirectorySuffix({ cwd: api })}`
  const backup = await RawWorkspaceBackup.create(
    root,
    'op',
    await verifyCheckpointDirectory({ cwd: api }, ref)
  )
  await backup.capturePath(root, 'api/file', null, checkpointBlob)
  await backup.verifyPreRestoreUnchanged()
  const plan = await readFile(path.join(backup.backupDir, 'recovery-1.json'), 'utf8')
  const [planned] = JSON.parse(plan)
  expect(planned).toMatchObject({ kind: 'file', hostPath: path.join(api, 'file') })
  expect(await readFile(planned.backupPath, 'utf8')).toBe('api edits')
  await writeFile(path.join(api, 'file'), 'checkpoint')
  await rename(api, path.join(root, 'moved'))
  await symlink(web, api, 'junction')

  const result = await backup.rollback()
  expect(await readFile(path.join(web, 'file'), 'utf8')).toBe('checkpoint')
  expect(result.failed).toBe(1)
  const recovery = await readFile(path.join(backup.backupDir, 'recovery.json'), 'utf8')
  const [entry] = JSON.parse(recovery)
  expect(entry).toMatchObject({ kind: 'file', hostPath: path.join(api, 'file') })
  expect(await readFile(entry.backupPath, 'utf8')).toBe('api edits')
  await rm(api)
  await rename(path.join(root, 'moved'), api)
  // A linked worktree can still have a readable HEAD after its shared metadata goes offline.
  await writeFile(path.join(gitDir, 'commondir'), '../offline\n')
  expect((await backup.rollback()).failed).toBe(0)
  expect(await readFile(path.join(api, 'file'), 'utf8')).toBe('api edits')
})

it('ignores the outer checkout only when the nested Git marker is missing', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-')))
  roots.push(root)
  const cwd = path.join(root, 'lib')
  const marker = path.join(cwd, '.git')
  const file = path.join(cwd, 'file')
  await promisify(execFile)('git', ['init', '--quiet', root])
  await promisify(execFile)('git', [
    'init',
    '--quiet',
    '--separate-git-dir',
    path.join(root, 'admin'),
    cwd
  ])
  if (!(await hasStableFolderIdentity(await lstat(cwd, { bigint: true })))) {
    return
  }
  const ref = `refs/orca/test${await checkpointDirectorySuffix({ cwd })}`
  const backup = await RawWorkspaceBackup.create(
    root,
    'op',
    await verifyCheckpointDirectory({ cwd }, ref)
  )
  await writeFile(file, 'edits')
  await backup.capturePath(cwd, 'file', null, checkpointBlob)
  await backup.verifyPreRestoreUnchanged()
  await writeFile(file, 'checkpoint')
  await rename(marker, path.join(root, 'offline'))
  await writeFile(marker, 'gitdir: ../unknown\n')
  expect((await backup.rollback()).failed).toBe(1)
  expect(await readFile(file, 'utf8')).toBe('checkpoint')
  await rm(marker)
  expect((await backup.rollback()).failed).toBe(0)
  expect(await readFile(file, 'utf8')).toBe('edits')
})

it('leaves the untracked file in place when its recovery map cannot be saved', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const file = path.join(root, 'file')
  await writeFile(file, 'untracked')
  const backup = await RawWorkspaceBackup.create(root, 'op', async () => {})
  await rename(backup.backupDir, path.join(root, 'original'))
  await mkdir(backup.backupDir)
  const replacement = path.join(backup.backupDir, 'keep')
  await writeFile(replacement, 'unrelated')
  await expect(backup.moveOutPath(root, 'gone')).resolves.toBe('missing')
  await expect(backup.moveOutPath(root, 'file')).rejects.toThrow(
    'The rewind backup directory changed.'
  )
  await backup.cleanup()
  expect(await readFile(file, 'utf8')).toBe('untracked')
  expect(await readFile(replacement, 'utf8')).toBe('unrelated')
})

it('keeps the live file when the original cannot be staged for rollback', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const file = path.join(root, 'file')
  await writeFile(file, 'local edits')
  const backup = await RawWorkspaceBackup.create(root, 'op')
  await backup.capturePath(root, 'file', null, checkpointBlob)
  await backup.verifyPreRestoreUnchanged()
  const [entry] = JSON.parse(await readFile(path.join(backup.backupDir, 'recovery-1.json'), 'utf8'))
  await rename(entry.backupPath, path.join(root, 'offline'))
  await writeFile(file, 'checkpoint')
  expect((await backup.rollback()).failed).toBe(1)
  expect(await readFile(file, 'utf8')).toBe('checkpoint')
  const pending = await readFile(path.join(backup.backupDir, 'recovery.json'), 'utf8')
  expect(JSON.parse(pending)).toEqual([entry])
})

it.skipIf(process.platform === 'win32')(
  'preserves non-UTF-8 symlink targets during rollback',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
    roots.push(root)
    const moved = path.join(root, 'untracked')
    const tracked = path.join(root, 'tracked')
    const target = Buffer.from('746172ff', 'hex')
    await symlink(target, moved)
    await symlink(target, tracked)
    const backup = await RawWorkspaceBackup.create(root, 'op')
    await backup.moveOutPath(root, 'untracked')
    await backup.capturePath(root, 'tracked', null, checkpointBlob)
    await backup.verifyPreRestoreUnchanged()
    await rm(tracked)
    await symlink('checkpoint', tracked)
    expect((await backup.rollback()).failed).toBe(0)
    expect(await readlink(moved, { encoding: 'buffer' })).toEqual(target)
    expect(await readlink(tracked, { encoding: 'buffer' })).toEqual(target)
  }
)

it.runIf(process.platform === 'win32')(
  'keeps a read-only file and its NTFS streams on rollback',
  async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
    roots.push(root)
    const file = path.join(root, 'file')
    await writeFile(file, 'original')
    await writeFile(`${file}:note`, 'alternate')
    await chmod(file, 0o444)
    const original = await lstat(file, { bigint: true })
    const backup = await RawWorkspaceBackup.create(root, 'op')
    try {
      expect(await backup.moveOutPath(root, 'file')).toBe('moved')
      expect((await backup.rollback()).failed).toBe(0)
      expect(await readFile(`${file}:note`, 'utf8')).toBe('alternate')
      expect(await lstat(file, { bigint: true })).toMatchObject({
        ino: original.ino,
        mode: original.mode
      })
    } finally {
      await chmod(file, 0o600).catch(() => {})
    }
  }
)

it('keeps a late arrival when rolling back an untracked file', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const file = path.join(root, 'file')
  await writeFile(file, 'original')
  const backup = await RawWorkspaceBackup.create(root, 'op', async (phase) => {
    if (phase === 'rollback' && !(await lstat(file).catch(() => null))) {
      await writeFile(file, 'late', { flag: 'wx' })
    }
  })
  await backup.moveOutPath(root, 'file')
  expect((await backup.rollback()).failed).toBe(1)
  expect(await readFile(file, 'utf8')).toBe('late')
  const [entry] = JSON.parse(await readFile(path.join(backup.backupDir, 'recovery.json'), 'utf8'))
  expect(await readFile(entry.backupPath, 'utf8')).toBe('original')
})

it('keeps an edit that lands between removing a checkpoint file and publishing the original', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const file = path.join(root, 'file')
  await writeFile(file, 'local edits')
  const backup = await RawWorkspaceBackup.create(root, 'op', async () => {
    if ((await readFile(file).catch(() => null)) === null) {
      await writeFile(file, 'concurrent edit', { flag: 'wx' })
    }
  })
  await backup.capturePath(root, 'file', null, checkpointBlob)
  await writeFile(file, 'checkpoint')
  expect((await backup.rollback()).failed).toBe(1)
  expect(await readFile(file, 'utf8')).toBe('concurrent edit')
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
  await expect(backup.moveOutPath(workspace, 'after.txt')).rejects.toThrow(
    'Untracked file was modified after rewind started: after.txt'
  )
})
