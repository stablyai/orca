import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises'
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
  await expect(backup.moveOutPath(workspace, 'after.txt')).rejects.toThrow(
    'Untracked file was modified after rewind started: after.txt'
  )
})
