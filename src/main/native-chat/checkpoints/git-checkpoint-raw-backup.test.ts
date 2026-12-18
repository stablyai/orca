import { mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises'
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

it('keeps the raw backup when a rollback path now leads to matching bytes in a sibling', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const api = path.join(root, 'api')
  const web = path.join(root, 'web')
  await mkdir(api)
  await mkdir(web)
  await writeFile(path.join(api, 'file'), 'api edits')
  await writeFile(path.join(web, 'file'), 'checkpoint')
  const backup = await RawWorkspaceBackup.create(root, 'op')
  const checkpointBlob = '61f429046c2578bdcf22fb3530be24f8c2bca3c4'
  await backup.capturePath(root, 'api/file', null, checkpointBlob)
  await writeFile(path.join(api, 'file'), 'checkpoint')
  await rename(api, path.join(root, 'moved'))
  await symlink(web, api, 'junction')

  const result = await backup.rollback()
  expect(await readFile(path.join(web, 'file'), 'utf8')).toBe('checkpoint')
  expect(result.failed).toBe(1)
  await rm(api)
  await rename(path.join(root, 'moved'), api)
  expect((await backup.rollback()).failed).toBe(0)
  expect(await readFile(path.join(api, 'file'), 'utf8')).toBe('api edits')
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
