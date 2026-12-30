import { execFileSync } from 'node:child_process'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as MappedDrives from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { RawWorkspaceBackup } from './git-checkpoint-raw-backup'

// What another program does in the middle of a rollback.
const race = vi.hoisted((): { beforeMkdir: (() => Promise<void>) | null } => ({
  beforeMkdir: null
}))
// Linux links as Windows sees them over the \\wsl.localhost share.
const share = vi.hoisted((): { hidesLinks: boolean; hidesFile: string | null } => ({
  hidesLinks: false,
  hidesFile: null
}))
vi.mock('../../../wsl/filesystem/wsl-mapped-drive-last-known-read', async (importOriginal) => ({
  ...(await importOriginal<typeof MappedDrives>()),
  wslMappedDriveDistroForPath: () => (share.hidesLinks ? 'Ubuntu' : null)
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const mocked = {
    ...actual,
    lstat: async (file: string, options: { bigint: true }) => {
      const info = await actual.lstat(file, options)
      if ((share.hidesLinks && info.isSymbolicLink()) || file === share.hidesFile) {
        throw Object.assign(new Error(`EISDIR: ${file}`), { code: 'EISDIR' })
      }
      return info
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      await race.beforeMkdir?.()
      return actual.mkdir(...args)
    }
  }
  return { ...mocked, default: mocked }
})

const roots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  race.beforeMkdir = null
  share.hidesLinks = false
  share.hidesFile = null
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

async function backedUpGuide() {
  const root = await mkdtemp(path.join(tmpdir(), 'orca-raw-backup-'))
  roots.push(root)
  const workspace = path.join(root, 'workspace')
  const docs = path.join(workspace, 'docs')
  await mkdir(docs, { recursive: true })
  await writeFile(path.join(docs, 'guide.txt'), 'guide\n')
  const backup = await RawWorkspaceBackup.create(path.join(root, 'backups'), 'op')
  await backup.capturePath(workspace, 'docs/guide.txt')
  return { workspace, docs, backup }
}

it('does not overwrite a file that appears while a removed one is put back', async () => {
  const { docs, backup } = await backedUpGuide()
  await rm(path.join(docs, 'guide.txt'))
  race.beforeMkdir = () => writeFile(path.join(docs, 'guide.txt'), 'somebody else\n')

  await expect(backup.rollback()).resolves.toMatchObject({ failed: 1 })
  expect(await readFile(path.join(docs, 'guide.txt'), 'utf8')).toBe('somebody else\n')
})

// Creating a symlink on Windows needs extra permissions.
it.skipIf(process.platform === 'win32')(
  'puts nothing into the folder that a link leads to when it replaces a parent during a rollback',
  async () => {
    const { workspace, docs, backup } = await backedUpGuide()
    await mkdir(path.join(workspace, 'manual'))
    await rm(docs, { recursive: true })
    race.beforeMkdir = () => symlink('manual', docs)

    await expect(backup.rollback()).resolves.toMatchObject({ failed: 1 })
    await expect(readFile(path.join(workspace, 'manual', 'guide.txt'))).rejects.toThrow('ENOENT')
  }
)

// Root and Windows can look into the folder anyway.
it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'does not take a file it cannot look at for absent, which a rollback would delete',
  async () => {
    const { workspace, docs, backup } = await backedUpGuide()
    await writeFile(path.join(docs, 'private.txt'), 'private\n')
    await chmod(docs, 0)
    try {
      await expect(backup.capturePath(workspace, 'docs/private.txt')).rejects.toThrow('EACCES')
      await expect(backup.rollback()).resolves.toMatchObject({ failed: 1 })
    } finally {
      await chmod(docs, 0o700)
    }
    await expect(backup.rollback()).resolves.toMatchObject({ failed: 0 })
    expect(await readFile(path.join(docs, 'private.txt'), 'utf8')).toBe('private\n')
  }
)

it('does not put a moved file behind a junction that leads elsewhere by then', async () => {
  const { workspace, docs, backup } = await backedUpGuide()
  const junction = path.join(workspace, 'junction')
  const other = path.join(workspace, 'other')
  await mkdir(other)
  await symlink(docs, junction, 'junction')
  await writeFile(path.join(docs, 'new.txt'), 'new\n')
  // Older than the backup, whose start tells late edits apart.
  await utimes(path.join(docs, 'new.txt'), 1_700_000_000, 1_700_000_000)
  await expect(backup.moveOutPath(workspace, 'junction/new.txt')).resolves.toBe('moved')

  await rm(junction)
  await symlink(other, junction, 'junction')
  await expect(backup.rollback()).resolves.toMatchObject({ failed: 1 })
  expect(await readdir(other)).toEqual([])
})

it('does not put a moved file behind a second junction that leads elsewhere by then', async () => {
  const { workspace, docs, backup } = await backedUpGuide()
  const first = path.join(workspace, 'first')
  const other = path.join(workspace, 'other')
  await mkdir(first)
  await mkdir(other)
  await symlink(first, path.join(workspace, 'junction'), 'junction')
  await symlink(docs, path.join(first, 'inner'), 'junction')
  await writeFile(path.join(docs, 'new.txt'), 'new\n')
  // Older than the backup, whose start tells late edits apart.
  await utimes(path.join(docs, 'new.txt'), 1_700_000_000, 1_700_000_000)
  await expect(backup.moveOutPath(workspace, 'junction/inner/new.txt')).resolves.toBe('moved')

  await rm(path.join(first, 'inner'))
  await symlink(other, path.join(first, 'inner'), 'junction')
  await expect(backup.rollback()).resolves.toMatchObject({ failed: 1 })
  expect(await readdir(other)).toEqual([])
})

it('puts a moved file back behind a junction that is still there', async () => {
  const { workspace, docs, backup } = await backedUpGuide()
  await symlink(docs, path.join(workspace, 'junction'), 'junction')
  await writeFile(path.join(docs, 'new.txt'), 'new\n')
  // Older than the backup, whose start tells late edits apart.
  await utimes(path.join(docs, 'new.txt'), 1_700_000_000, 1_700_000_000)
  await expect(backup.moveOutPath(workspace, 'junction/new.txt')).resolves.toBe('moved')

  await expect(backup.rollback()).resolves.toEqual({ failed: 0, errors: [] })
  expect(await readFile(path.join(docs, 'new.txt'), 'utf8')).toBe('new\n')
})

// Creating a symlink on Windows needs extra permissions.
it.skipIf(process.platform === 'win32')(
  'backs up a folder that a Linux link replaced, and admits that it cannot put the link back',
  async () => {
    const { workspace, docs, backup } = await backedUpGuide()
    const link = path.join(workspace, 'manual')
    await symlink('docs', link)
    share.hidesLinks = true

    await backup.capturePath(workspace, 'manual/guide.txt')
    await expect(backup.verifyPreRestoreUnchanged()).resolves.toBeUndefined()
    await expect(backup.rollback()).resolves.toEqual({ failed: 0, errors: [] })

    await rm(link)
    await mkdir(link)
    await expect(backup.rollback()).resolves.toMatchObject({ failed: 1 })
    expect(await readFile(path.join(docs, 'guide.txt'), 'utf8')).toBe('guide\n')
  }
)

it('does not take an ordinary file outside a distro for a link, which would leave it without a copy', async () => {
  const { workspace, docs, backup } = await backedUpGuide()
  const notes = path.join(docs, 'notes.txt')
  await writeFile(notes, 'user text\n')
  share.hidesFile = notes

  await expect(backup.capturePath(workspace, 'docs/notes.txt')).rejects.toThrow('EISDIR')
  await expect(backup.rollback()).resolves.toEqual({ failed: 0, errors: [] })
  expect(await readFile(notes, 'utf8')).toBe('user text\n')
})
