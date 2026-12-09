import { temporaryFlatObjectViews } from './native-chat-temporary-object-view'
import { lstat, mkdir, readFile, rm, writeFile, rename } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  temporaryArchiveDigest,
  checkedTemporaryArchivePath,
  restoreTemporaryArchiveFiles,
  temporaryArchiveDirectory
} from './native-chat-temporary-archive-files'
import {
  temporaryArchiveGit,
  temporaryObjectDirectories,
  type TemporaryStorageGit
} from './native-chat-temporary-archive-git'
import { parseCompactTemporaryRecoveryRecord } from './native-chat-temporary-recovery-validation'
import { withTemporaryArchiveSpace } from './native-chat-temporary-archive-space'

export async function restoreCompactTemporaryCheckout(
  recordPath: string,
  destination: string,
  runGit?: TemporaryStorageGit,
  fetchPublished = false,
  reserve = 40 * 1024 ** 3
): Promise<void> {
  const directory = resolve(recordPath, '..', '..', '..')
  const record = parseCompactTemporaryRecoveryRecord(JSON.parse(await readFile(recordPath, 'utf8')))
  const bundle = checkedTemporaryArchivePath(directory, record.bundle)
  if ((await temporaryArchiveDigest(bundle)) !== record.bundleDigest) {
    throw new Error('Recovery bundle differs from its verified digest')
  }
  for (const path of record.deleted) {
    checkedTemporaryArchivePath(destination, path)
    if (!path || path === '.git' || path.startsWith('.git/')) {
      throw new Error('Invalid deleted recovery path')
    }
  }
  if (await lstat(destination).catch(() => null)) {
    throw Object.assign(new Error('Recovery destination already exists'), { code: 'EEXIST' })
  }
  const staging = join(dirname(destination), `.orca-recovery-${randomUUID()}`)
  const git = temporaryArchiveGit(runGit)
  try {
    await temporaryArchiveDirectory(staging)
    await git(staging, ['-c', 'init.defaultObjectFormat=sha1', 'init', '--template='])
    const alternatives = new Set<string>()
    for (const base of record.bases) {
      for (const path of base.localPaths) {
        try {
          const common = resolve(path, (await git(path, ['rev-parse', '--git-common-dir'])).trim())
          for (const objects of await temporaryObjectDirectories(join(common, 'objects'))) {
            alternatives.add(objects)
          }
        } catch {
          /* Missing local published copies can be fetched explicitly. */
        }
      }
    }
    const objectViews = join(staging, '.git', 'orca-published-objects')
    const flatViews = await temporaryFlatObjectViews(objectViews, [...alternatives])
    const alternates = join(staging, '.git', 'objects', 'info', 'alternates')
    if (alternatives.size) {
      await writeFile(
        alternates,
        `${flatViews.map((path) => path.split(sep).join('/')).join('\n')}\n`,
        { mode: 0o600 }
      )
    }
    try {
      await git(staging, ['bundle', 'verify', bundle])
    } catch (error) {
      if (!fetchPublished) {
        throw new Error(
          `Published Git prerequisites are unavailable locally; restore with --fetch-published to retrieve them: ${String(error)}`
        )
      }
      for (const base of record.bases) {
        await withTemporaryArchiveSpace(
          staging,
          reserve,
          () => false,
          (signal) =>
            git(
              staging,
              [
                '-c',
                'protocol.https.allow=always',
                '-c',
                'protocol.ssh.allow=always',
                'fetch',
                '--no-tags',
                '--no-recurse-submodules',
                '--',
                base.url,
                ...base.refs.map((ref) => ref.name)
              ],
              undefined,
              signal
            )
        )
      }
      await git(staging, ['bundle', 'verify', bundle])
    }
    await git(staging, ['bundle', 'unbundle', bundle])
    const { checkpoint } = record
    const metadata = {
      version: record.version,
      originalPath: record.originalPath,
      createdAt: record.createdAt,
      head: record.head,
      headReference: record.headReference,
      refs: record.refs,
      bases: record.bases,
      files: record.files,
      deleted: record.deleted
    }
    if (
      (await git(staging, ['rev-parse', `${checkpoint}:manifest.json`])).trim() !==
      (await git(staging, ['hash-object', '--stdin'], JSON.stringify(metadata))).trim()
    ) {
      throw new Error('Recovery record differs from verified Git checkpoint')
    }
    await git(staging, ['fsck', '--connectivity-only', '--no-dangling', '--no-reflogs', checkpoint])
    if (record.head) {
      await git(staging, ['update-ref', '--no-deref', 'HEAD', record.head])
      await git(staging, ['read-tree', '--reset', '-u', record.head])
    }
    await git(
      staging,
      ['update-ref', '--stdin'],
      record.refs
        .filter((ref) => !ref.symbolic)
        .map((ref) => `update ${ref.name} ${ref.oid}\n`)
        .join('')
    )
    for (const ref of record.refs.filter((ref) => ref.symbolic)) {
      await git(staging, ['symbolic-ref', ref.name, ref.symbolic])
    }
    if (record.headReference) {
      await git(staging, ['symbolic-ref', 'HEAD', record.headReference])
    } else if (record.head) {
      await writeFile(join(staging, '.git', 'HEAD'), `${record.head}\n`)
    }
    await git(staging, ['update-ref', 'refs/orca-recovery/checkpoint', checkpoint])
    await withTemporaryArchiveSpace(
      staging,
      reserve,
      () => false,
      (signal) => git(staging, ['repack', '-a', '-d'], undefined, signal)
    )
    await rm(alternates, { force: true })
    await rm(objectViews, { recursive: true, force: true })
    await git(staging, ['update-ref', '-d', 'refs/orca-recovery/checkpoint'])
    const overlay = join(directory, `.restore-overlay-${randomUUID()}`)
    try {
      await restoreTemporaryArchiveFiles(overlay, directory, record.files)
      for (const file of record.files.filter((entry) => entry.kind !== 'directory')) {
        const target = checkedTemporaryArchivePath(staging, file.path)
        const parts = file.path.split('/')
        for (let index = 1; index < parts.length; index++) {
          const parent = checkedTemporaryArchivePath(staging, parts.slice(0, index).join('/'))
          const info = await lstat(parent).catch(() => null)
          if (info && (!info.isDirectory() || info.isSymbolicLink())) {
            throw new Error('Recovery ancestor is not a plain directory')
          }
          if (!info) {
            await mkdir(parent, { mode: 0o700 })
          }
        }
        await rm(target, { recursive: true, force: true })
        await rename(checkedTemporaryArchivePath(overlay, file.path), target)
      }
    } finally {
      await rm(overlay, { recursive: true, force: true })
    }
    if (!record.files.some((file) => file.path === '.git/index')) {
      await rm(join(staging, '.git', 'index'), { force: true })
    }
    for (const path of record.deleted) {
      await rm(checkedTemporaryArchivePath(staging, path), { recursive: true, force: true })
    }
    for (const name of ['config', 'config.worktree']) {
      const config = join(staging, '.git', name)
      if (await lstat(config).catch(() => null)) {
        await git(staging, ['config', '--file', config, 'core.worktree', destination])
        await git(staging, ['config', '--file', config, 'core.bare', 'false'])
      }
    }
    await git(staging, ['--work-tree', staging, 'fsck', '--connectivity-only', '--no-dangling'])
    if (await lstat(destination).catch(() => null)) {
      throw new Error('Recovery destination appeared during restoration')
    }
    await rename(staging, destination)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}
