import { linkedTemporaryCheckoutFiles } from './native-chat-temporary-linked-checkout'
import {
  temporaryCheckoutUnchanged,
  type TemporaryCheckoutSnapshot
} from './native-chat-temporary-checkout-inspection'
import { withTemporaryArchiveSpace } from './native-chat-temporary-archive-space'
import { randomUUID } from 'node:crypto'
import { copyFile, lstat, mkdir, open, rm } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { lock } from 'proper-lockfile'
import { syncDirectory } from '../../../shared/file-write/sync-directory.ts'
import { ownedByOrca, OWNER_MARKER } from './native-chat-temporary-folder.ts'
import {
  durableTemporaryArchiveFile,
  preserveTemporaryArchiveFiles,
  validateTemporaryArchiveFiles,
  temporaryArchiveDirectory,
  type TemporaryArchiveFile
} from './native-chat-temporary-archive-files.ts'
import {
  checkpointTemporaryGitArchive,
  preserveTemporaryGitObjects,
  temporaryArchiveGit,
  temporaryArchiveOid,
  TEMPORARY_CHECKOUT_ARCHIVE_NAME,
  temporaryCheckoutArchiveRoot,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git.ts'

export type TemporaryCheckoutArchiveRecord = {
  version: 1
  originalPath: string
  checkpoint: string
  bundle: string
  files: TemporaryArchiveFile[]
}
export type TemporaryCheckoutArchive = {
  directory: string
  store: string
  verifier: string
  git: TemporaryStorageGit
  assertLocked: () => void
  release: () => Promise<void>
  verifiedObjects: Set<string>
}

export async function openTemporaryCheckoutArchive(
  stateDirectory: string,
  key: string,
  runGit?: TemporaryStorageGit
): Promise<TemporaryCheckoutArchive> {
  if (!/^[0-9a-f]{32}$/.test(key)) {
    throw new Error('Invalid archive namespace')
  }
  const root = temporaryCheckoutArchiveRoot(stateDirectory)
  const parent = join(root, key)
  for (const folder of [join(stateDirectory, 'state'), root, parent]) {
    await temporaryArchiveDirectory(folder)
  }
  const directory = join(parent, TEMPORARY_CHECKOUT_ARCHIVE_NAME)
  if (!(await lstat(directory).catch(() => null))) {
    await mkdir(directory, { mode: 0o700 })
    await durableTemporaryArchiveFile(join(directory, OWNER_MARKER), key)
  }
  await temporaryArchiveDirectory(directory)
  if (!(await ownedByOrca(directory, key))) {
    throw new Error('Archive ownership cannot be verified')
  }
  let compromised: Error | undefined
  const release = await lock(join(directory, 'transaction'), {
    realpath: false,
    retries: 0,
    onCompromised: (error) => {
      compromised = error
    }
  })
  const assertLocked = () => {
    if (compromised) {
      throw compromised
    }
  }
  try {
    const git = temporaryArchiveGit(runGit)
    const store = join(directory, 'store.git')
    const verifier = join(directory, 'verified.git')
    for (const folder of [
      store,
      verifier,
      join(directory, 'bundles'),
      join(directory, 'records')
    ]) {
      await temporaryArchiveDirectory(folder)
    }
    for (const repository of [store, verifier]) {
      if (await lstat(join(repository, 'objects', 'info', 'alternates')).catch(() => null)) {
        throw new Error('Recovery store must be self-contained')
      }
      await git(repository, [
        '-c',
        'init.defaultObjectFormat=sha1',
        'init',
        '--bare',
        '--template='
      ])
      await rm(join(repository, 'objects', 'pack', 'multi-pack-index'), { force: true })
      await rm(join(repository, 'objects', 'pack', 'multi-pack-index.d'), {
        recursive: true,
        force: true
      })
      await git(repository, ['config', 'gc.auto', '0'])
      await git(repository, ['config', 'gc.pruneExpire', 'never'])
    }
    return {
      directory,
      store,
      verifier,
      git,
      assertLocked,
      release: async () => {
        if (!compromised) {
          await release()
        }
      },
      verifiedObjects: new Set()
    }
  } catch (error) {
    if (!compromised) {
      await release()
    }
    throw error
  }
}

export async function archiveTemporaryCheckout(
  path: string,
  snapshot: TemporaryCheckoutSnapshot,
  archive: TemporaryCheckoutArchive,
  reserve: number,
  stopped: () => boolean
): Promise<{ recordPath: string; snapshot: TemporaryCheckoutSnapshot }> {
  archive.assertLocked()
  const id = randomUUID()
  const { git, store } = archive
  const files = snapshot.files
  const indexed = (await git(path, ['ls-files', '-z'])).split('\0').filter(Boolean)
  const assertFilters = async (prefix: readonly string[]): Promise<void> => {
    const attributes = (
      await git(
        path,
        [...prefix, 'check-attr', '-z', '--stdin', 'filter'],
        indexed.join('\0') + (indexed.length ? '\0' : '')
      )
    ).split('\0')
    if (attributes.length !== indexed.length * 3 + 1) {
      throw new Error('Checkout attributes could not be verified')
    }
    for (let index = 2; index < attributes.length - 1; index += 3) {
      if (!['unspecified', 'unset'].includes(attributes[index])) {
        throw new Error('Custom checkout filters prevent safe patch capture')
      }
    }
  }
  await assertFilters([])
  await preserveTemporaryArchiveFiles(path, archive.directory, files, reserve, stopped)
  await preserveTemporaryGitObjects(
    join(snapshot.commonDirectory, 'objects'),
    store,
    reserve,
    stopped,
    archive.verifiedObjects
  )
  const refs = (
    await git(path, [
      'for-each-ref',
      '--format=%(objectname) %(objecttype) %(*objectname) %(*objecttype) %(refname) %(symref)',
      'refs'
    ])
  )
    .split('\n')
    .filter(Boolean)
  if (refs.length > 20_000) {
    throw new Error('Too many source refs for a bounded recovery bundle')
  }
  const roots = refs.map((line) => {
    const [oid, kind, peeled, peeledKind] = line.split(' ')
    return {
      oid,
      ...(kind === 'commit' ? { commit: oid } : peeledKind === 'commit' ? { commit: peeled } : {})
    }
  })
  const head = snapshot.head
  if (head && !temporaryArchiveOid.test(head)) {
    throw new Error('Invalid checkout HEAD')
  }
  if (head) {
    roots.push({ oid: head, commit: head })
  }
  const recordDirectory = join(archive.directory, 'records', id)
  await temporaryArchiveDirectory(recordDirectory)
  const restorationFiles = await linkedTemporaryCheckoutFiles(
    snapshot,
    refs.map((line) => {
      const fields = line.split(' ')
      return { oid: fields[0], name: fields[4], symbolic: fields[5] ?? '' }
    }),
    recordDirectory,
    archive.directory,
    reserve,
    stopped
  )
  validateTemporaryArchiveFiles(path, restorationFiles)
  const sourceIndex = join(snapshot.gitDirectory, 'index')
  if (await lstat(sourceIndex).catch(() => null)) {
    await copyFile(sourceIndex, join(store, 'index'))
  } else {
    await rm(join(store, 'index'), { force: true })
    await git(store, ['read-tree', '--empty'])
  }
  if (files.some((file) => file.path.startsWith('.git/sharedindex.'))) {
    throw new Error('Split Git index needs explicit archival support')
  }
  const patchGit = ['--git-dir', store, '--work-tree', path]
  await assertFilters(patchGit)
  for (const [name, args] of [
    [
      'staged.patch',
      ['diff', '--cached', ...(head ? [head] : []), '--binary', '--no-ext-diff', '--no-textconv']
    ],
    ['unstaged.patch', ['diff', '--binary', '--no-ext-diff', '--no-textconv']]
  ] as const) {
    const patch = join(recordDirectory, name)
    await durableTemporaryArchiveFile(patch, '')
    await withTemporaryArchiveSpace(store, reserve, stopped, (signal) =>
      git(path, [...patchGit, ...args, `--output=${patch}`], undefined, signal)
    )
    const handle = await open(patch, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  if (!(await temporaryCheckoutUnchanged(path, snapshot, stopped))) {
    throw new Error('Checkout changed while preserving files')
  }
  const metadata = {
    version: 1 as const,
    originalPath: path,
    files: restorationFiles,
    ...(snapshot.administrativeFiles
      ? {
          linkedGit: {
            gitDirectory: snapshot.gitDirectory,
            commonDirectory: snapshot.commonDirectory,
            head: snapshot.head,
            administrativeFiles: snapshot.administrativeFiles,
            pointer: files.find((file) => file.path === '.git')?.digest
          }
        }
      : {})
  }
  const checkpoint = await withTemporaryArchiveSpace(store, reserve, stopped, (signal) =>
    checkpointTemporaryGitArchive(
      store,
      archive.verifier,
      join(archive.directory, 'bundles'),
      (cwd, args, input) => git(cwd, args, input, signal),
      JSON.stringify(metadata),
      roots,
      id
    )
  )
  const record: TemporaryCheckoutArchiveRecord = {
    ...metadata,
    ...checkpoint,
    bundle: relative(archive.directory, checkpoint.bundle)
  }
  const recordPath = join(recordDirectory, 'record.json')
  await durableTemporaryArchiveFile(recordPath, JSON.stringify(record))
  await syncDirectory(join(archive.directory, 'bundles'))
  const index = await open(join(archive.directory, 'INDEX.jsonl'), 'a', 0o600)
  try {
    await index.writeFile(
      `${JSON.stringify({
        at: new Date().toISOString(),
        originalPath: path,
        record: relative(archive.directory, recordPath),
        checkpoint: checkpoint.checkpoint,
        restoreArguments: [
          '--restore-record',
          recordPath,
          '--destination',
          '<new empty recovery directory>'
        ]
      })}\n`
    )
    await index.sync()
  } finally {
    await index.close()
  }
  archive.assertLocked()
  return { recordPath, snapshot }
}
