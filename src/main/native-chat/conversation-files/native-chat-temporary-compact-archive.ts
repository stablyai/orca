import { temporaryRepositoryObjectSources } from './native-chat-temporary-object-sources'
import { randomUUID } from 'node:crypto'
import { lstat, open, readFile, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { syncDirectory } from '../../../shared/file-write/sync-directory'
import {
  durableTemporaryArchiveFile,
  preserveTemporaryArchiveFiles,
  temporaryArchiveDirectory,
  validateTemporaryArchiveFiles,
  type TemporaryArchiveFile
} from './native-chat-temporary-archive-files'
import {
  temporaryCheckoutUnchanged,
  type TemporaryCheckoutSnapshot
} from './native-chat-temporary-checkout-inspection'
import type { TemporaryCheckoutArchive } from './native-chat-temporary-checkout-archive'
import { temporaryRecoveryFiles } from './native-chat-temporary-recovery-files'
import {
  recoverTemporaryIndexTrees,
  type TemporaryIndexReconstruction
} from './native-chat-temporary-recovery-index'
import { temporaryPublishedBases } from './native-chat-temporary-published-bases'
import {
  createTemporaryRecoveryBundle,
  TEMPORARY_RECOVERY_MERGE_REFS,
  type TemporaryRecoveryMetadata
} from './native-chat-temporary-recovery-bundle'
import { withTemporaryArchiveSpace } from './native-chat-temporary-archive-space'
import type { CompactTemporaryRecoveryRecord } from './native-chat-temporary-recovery-record'

export async function archiveCompactTemporaryCheckout(
  path: string,
  snapshot: TemporaryCheckoutSnapshot,
  archive: TemporaryCheckoutArchive,
  reserve: number,
  stopped: () => boolean,
  retained?: { originalPath: string; createdAt: number }
): Promise<{ recordPath: string; snapshot: TemporaryCheckoutSnapshot }> {
  archive.assertLocked()
  const { git } = archive
  for (const name of [
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'REBASE_HEAD'
  ]) {
    if (await lstat(join(snapshot.gitDirectory, name)).catch(() => null)) {
      throw new Error('In-progress rebase or sequencer recovery is unavailable; checkout retained')
    }
  }
  const merging = await lstat(join(snapshot.gitDirectory, 'MERGE_HEAD')).catch(() => null)
  const id = randomUUID()
  const directory = join(archive.directory, 'records', id)
  await temporaryArchiveDirectory(directory)
  const indexed = (await git(path, ['ls-files', '-z'])).split('\0').filter(Boolean)
  for (const prefix of [[], ['--cached']]) {
    const attrs = (
      await git(
        path,
        ['check-attr', ...prefix, '-z', '--stdin', 'filter'],
        indexed.join('\0') + (indexed.length ? '\0' : '')
      )
    ).split('\0')
    if (
      attrs.length !== indexed.length * 3 + 1 ||
      attrs.some((value, index) => index % 3 === 2 && !['unspecified', 'unset'].includes(value))
    ) {
      throw new Error('Custom checkout filters prevent safe compact recovery')
    }
  }
  const privateIndex = join(directory, 'read.index')
  // Copying an index changes its timestamp and can hide racy same-size edits.
  await git(path, ['read-tree', '--empty'], undefined, undefined, privateIndex)
  const stagedEntries = await git(path, ['ls-files', '--stage', '-z'])
  if (stagedEntries) {
    await git(path, ['update-index', '-z', '--index-info'], stagedEntries, undefined, privateIndex)
  }
  const select = (readGit: typeof git) =>
    temporaryRecoveryFiles(path, snapshot.head, snapshot.files, readGit, privateIndex)
  const reconstruction: TemporaryIndexReconstruction = { trees: false, blobs: new Map() }
  const selected = await select(git)
    .catch((error: unknown) =>
      withTemporaryArchiveSpace(directory, reserve, stopped, (signal) =>
        recoverTemporaryIndexTrees(
          {
            path,
            directory,
            commonDirectory: snapshot.commonDirectory,
            indexFile: privateIndex,
            stagedEntries,
            git,
            signal,
            reconstruction,
            regularFiles: new Set(
              snapshot.files.filter((file) => file.kind === 'file').map((file) => file.path)
            )
          },
          error,
          select
        )
      ).then((selected) => {
        reconstruction.trees = true
        return selected
      })
    )
    .finally(() => rm(privateIndex, { force: true }))
  await preserveTemporaryArchiveFiles(path, archive.directory, selected.files, reserve, stopped)
  const files = new Map(selected.files.map((file) => [file.path, file]))
  const addDirectory = (name: string) =>
    files.set(name, { path: name, mode: 0o700, kind: 'directory', identity: 'derived' })
  for (const name of ['', '.git', '.git/objects']) {
    addDirectory(name)
  }
  for (const [root, names] of [
    [
      snapshot.gitDirectory,
      [
        'index',
        'config.worktree',
        ...(merging ? [...TEMPORARY_RECOVERY_MERGE_REFS, 'MERGE_MSG', 'MERGE_MODE'] : [])
      ]
    ],
    [snapshot.commonDirectory, ['config', 'info/exclude', 'info/sparse-checkout']]
  ] as const) {
    for (const name of names) {
      const info = await lstat(join(root, name), { bigint: true }).catch(() => null)
      if (!info) {
        continue
      }
      if (!info.isFile() || info.isSymbolicLink()) {
        throw new Error('Recovery Git metadata must be plain files')
      }
      const file: TemporaryArchiveFile = {
        path: name,
        kind: 'file',
        mode: Number(info.mode & 0o777n),
        identity: `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`
      }
      await preserveTemporaryArchiveFiles(root, archive.directory, [file], reserve, stopped)
      files.set(`.git/${name}`, { ...file, path: `.git/${name}` })
    }
  }
  for (const file of files.values()) {
    const parts = file.path.split('/')
    for (let index = 1; index < parts.length; index++) {
      const parent = parts.slice(0, index).join('/')
      if (!files.has(parent)) {
        addDirectory(parent)
      }
    }
  }
  const refs = (
    await git(path, ['for-each-ref', '--format=%(objectname) %(refname) %(symref)', 'refs'])
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [oid, name, symbolic = ''] = line.split(' ')
      if (
        !/^[0-9a-f]{40}$/.test(oid) ||
        !/^refs\/[^\s]+$/.test(name) ||
        (symbolic && !/^refs\/[^\s]+$/.test(symbolic))
      ) {
        throw new Error('Invalid recovery ref')
      }
      return { oid, name, symbolic }
    })
  if (refs.length > 20_000) {
    throw new Error('Too many recovery refs')
  }
  const headText = await readFile(join(snapshot.gitDirectory, 'HEAD'), 'utf8')
  const symbolic = /^ref: (refs\/[^\s]+)\r?\n?$/.exec(headText)
  const published = await temporaryRepositoryObjectSources(archive.publishedRepositories, git)
  const bases = await temporaryPublishedBases(path, git, archive.publishedRepositories)
  for (const base of bases) {
    base.localPaths = [...new Set([...base.localPaths, ...published.repositories])]
  }
  const metadata: TemporaryRecoveryMetadata = {
    version: 2,
    originalPath: retained?.originalPath ?? path,
    createdAt: retained?.createdAt ?? Date.now(),
    head: snapshot.head,
    headReference: symbolic?.[1] ?? null,
    refs,
    bases,
    files: [...files.values()].sort((a, b) => a.path.localeCompare(b.path)),
    deleted: selected.deleted
  }
  validateTemporaryArchiveFiles(path, metadata.files)
  const checkpoint = await withTemporaryArchiveSpace(directory, reserve, stopped, (signal) =>
    createTemporaryRecoveryBundle(
      directory,
      snapshot,
      metadata,
      (cwd, args, input) => git(cwd, args, input, signal),
      published.objects,
      reconstruction
    )
  )
  if (!(await temporaryCheckoutUnchanged(path, snapshot, stopped))) {
    throw new Error('Checkout changed during compact preservation')
  }
  const record: CompactTemporaryRecoveryRecord = {
    ...metadata,
    ...checkpoint,
    bundle: relative(archive.directory, join(directory, 'work.bundle'))
  }
  const recordPath = join(directory, 'record.json')
  await durableTemporaryArchiveFile(join(directory, 'selection-revision'), '2\n')
  await durableTemporaryArchiveFile(recordPath, JSON.stringify(record))
  await syncDirectory(directory)
  const index = await open(join(archive.directory, 'INDEX.jsonl'), 'a', 0o600)
  try {
    await index.writeFile(
      `${JSON.stringify({ at: new Date(record.createdAt).toISOString(), originalPath: metadata.originalPath, record: relative(archive.directory, recordPath), checkpoint: record.checkpoint, restoreArguments: ['--restore-record', recordPath, '--destination', '<new empty recovery directory>'] })}\n`
    )
    await index.sync()
  } finally {
    await index.close()
  }
  archive.assertLocked()
  return { recordPath, snapshot }
}
