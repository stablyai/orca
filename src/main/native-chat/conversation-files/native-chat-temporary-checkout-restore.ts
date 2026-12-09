import { openTemporaryCheckoutArchive } from './native-chat-temporary-checkout-archive'
import { recordTemporaryArchiveRestore } from './native-chat-temporary-restore-leases'
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { ownedByOrca } from './native-chat-temporary-folder.ts'
import {
  restoreTemporaryArchiveFiles,
  type TemporaryArchiveFile
} from './native-chat-temporary-archive-files.ts'
import {
  temporaryArchiveGit,
  temporaryArchiveOid,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git.ts'

export async function restoreTemporaryCheckoutArchive(
  recordPath: string,
  destination: string,
  runGit?: TemporaryStorageGit,
  fetchPublished = false,
  reserve = 40 * 1024 ** 3,
  archiveLocked = false
): Promise<void> {
  const directory = resolve(recordPath, '..', '..', '..')
  const archiveInfo = await lstat(directory)
  if (
    !archiveInfo.isDirectory() ||
    archiveInfo.isSymbolicLink() ||
    !(await ownedByOrca(directory, directory.split(sep).at(-2)!))
  ) {
    throw new Error('Recovery archive is unverified')
  }
  if (!archiveLocked) {
    const archive = await openTemporaryCheckoutArchive(
      resolve(directory, '..', '..', '..', '..'),
      basename(dirname(directory)),
      runGit
    )
    try {
      return await restoreTemporaryCheckoutArchive(
        recordPath,
        destination,
        runGit,
        fetchPublished,
        reserve,
        true
      )
    } finally {
      await archive.release()
    }
  }
  const record: unknown = JSON.parse(await readFile(recordPath, 'utf8'))
  if (record && typeof record === 'object' && 'version' in record && record.version === 2) {
    const { restoreCompactTemporaryCheckout } =
      await import('./native-chat-temporary-compact-restore')
    return restoreCompactTemporaryCheckout(recordPath, destination, runGit, fetchPublished, reserve)
  }
  if (
    !record ||
    typeof record !== 'object' ||
    !('version' in record) ||
    record.version !== 1 ||
    !('checkpoint' in record) ||
    typeof record.checkpoint !== 'string' ||
    !temporaryArchiveOid.test(record.checkpoint) ||
    !('files' in record) ||
    !Array.isArray(record.files)
  ) {
    throw new Error('Invalid recovery record')
  }
  const files: TemporaryArchiveFile[] = []
  for (const value of record.files) {
    const entry: unknown = value
    if (
      !entry ||
      typeof entry !== 'object' ||
      !('path' in entry) ||
      typeof entry.path !== 'string' ||
      !('mode' in entry) ||
      typeof entry.mode !== 'number' ||
      !Number.isInteger(entry.mode) ||
      entry.mode < 0 ||
      entry.mode > 511 ||
      !('kind' in entry) ||
      typeof entry.kind !== 'string' ||
      !['file', 'directory', 'symlink'].includes(entry.kind) ||
      !('identity' in entry) ||
      typeof entry.identity !== 'string'
    ) {
      throw new Error('Invalid preserved file')
    }
    if (entry.kind !== 'file' && entry.kind !== 'directory' && entry.kind !== 'symlink') {
      throw new Error('Invalid preserved file kind')
    }
    files.push({
      path: entry.path,
      mode: entry.mode,
      kind: entry.kind,
      identity: entry.identity,
      ...('digest' in entry && typeof entry.digest === 'string' ? { digest: entry.digest } : {}),
      ...('target' in entry && typeof entry.target === 'string' ? { target: entry.target } : {})
    })
  }
  const git = temporaryArchiveGit(runGit)
  const store = join(directory, 'store.git')
  if (
    !('originalPath' in record) ||
    typeof record.originalPath !== 'string' ||
    (await git(store, ['rev-parse', `${record.checkpoint}:manifest.json`])).trim() !==
      (
        await git(
          store,
          ['hash-object', '--stdin'],
          JSON.stringify({
            version: 1,
            originalPath: record.originalPath,
            files,
            ...('linkedGit' in record ? { linkedGit: record.linkedGit } : {})
          })
        )
      ).trim()
  ) {
    throw new Error('Recovery record differs from verified Git checkpoint')
  }
  await git(store, [
    'fsck',
    '--connectivity-only',
    '--no-dangling',
    '--no-reflogs',
    record.checkpoint
  ])
  await recordTemporaryArchiveRestore(directory, destination)
  await restoreTemporaryArchiveFiles(destination, directory, files)
  for (const name of ['config', 'config.worktree']) {
    const config = join(destination, '.git', name)
    if (await lstat(config).catch(() => null)) {
      await git(destination, ['config', '--file', config, 'core.worktree', destination])
      await git(destination, ['config', '--file', config, 'core.bare', 'false'])
    }
  }
  const info = join(destination, '.git', 'objects', 'info')
  await mkdir(info, { recursive: true })
  await writeFile(join(info, 'alternates'), `${join(store, 'objects').split(sep).join('/')}\n`, {
    mode: 0o600
  })
  await git(destination, ['fsck', '--connectivity-only', '--no-dangling'])
}
