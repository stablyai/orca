import { mapWithConcurrencyUntilFailure } from '../../../shared/concurrency/map-with-concurrency.ts'
import { constants } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  rename,
  statfs,
  rm,
  symlink
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { syncDirectory } from '../../../shared/file-write/sync-directory.ts'

const reservedCopyBytes = new Map<number, number>()

export type TemporaryArchiveFile = {
  path: string
  mode: number
  kind: 'file' | 'directory' | 'symlink'
  identity: string
  digest?: string
  target?: string
}

export async function temporaryArchiveDirectory(path: string): Promise<void> {
  const info = await lstat(path).catch(() => null)
  if (!info) {
    await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST') {
        throw error
      }
    })
    await syncDirectory(dirname(path))
  }
  const current = await lstat(path)
  if (!current.isDirectory() || current.isSymbolicLink()) {
    throw new Error('Archive directory is not a plain directory')
  }
}

export async function durableTemporaryArchiveFile(path: string, data: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600)
  try {
    await handle.writeFile(data)
    await handle.sync()
  } finally {
    await handle.close()
  }
  await syncDirectory(dirname(path))
}

export async function temporaryArchiveDigest(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!(await handle.stat()).isFile()) {
      throw new Error('Archive payload is not a regular file')
    }
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(256 * 1024)
    for (;;) {
      const { bytesRead } = await handle.read(buffer)
      if (!bytesRead) {
        break
      }
      hash.update(buffer.subarray(0, bytesRead))
    }
    return hash.digest('hex')
  } finally {
    await handle.close()
  }
}

export async function scanTemporaryArchiveFiles(
  root: string,
  stopped: () => boolean,
  excluded: readonly string[] = []
): Promise<TemporaryArchiveFile[]> {
  const pending = ['']
  const files: TemporaryArchiveFile[] = []
  while (pending.length) {
    if (stopped() || files.length >= 100_000) {
      throw new Error('Checkout preservation scan is incomplete')
    }
    const part = pending.pop()!
    if (excluded.includes(part.split(sep).join('/'))) {
      continue
    }
    const path = join(root, part)
    const info = await lstat(path, { bigint: true })
    const kind = info.isSymbolicLink()
      ? 'symlink'
      : info.isDirectory()
        ? 'directory'
        : info.isFile()
          ? 'file'
          : null
    if (!kind) {
      throw new Error('Checkout contains a special file that cannot be preserved')
    }
    if (part && part.endsWith('.lock') && (part === '.git' || part.startsWith(`.git${sep}`))) {
      throw new Error('Checkout Git metadata is locked')
    }
    if (part.split(sep).includes('.git') && part !== '.git' && !part.startsWith(`.git${sep}`)) {
      throw new Error('Nested Git checkout must be reclaimed separately')
    }
    const identity = `${info.dev}:${info.ino}:${info.mode}:${info.size}:${info.mtimeNs}:${part ? info.ctimeNs : ''}`
    const entry: TemporaryArchiveFile = {
      path: part.split(sep).join('/'),
      mode: Number(info.mode & 0o777n),
      kind,
      identity
    }
    if (kind === 'symlink') {
      entry.target = await readlink(path)
    }
    files.push(entry)
    if (kind === 'directory') {
      if (part === join('.git', 'objects')) {
        continue
      }
      const entries = await readdir(path)
      for (const name of entries) {
        if (name.includes('\ufffd') || /[\r\n\0\\]/.test(name)) {
          throw new Error('Unsupported checkout filename')
        }
        pending.push(join(part, name))
      }
    }
    if (files.length % 128 === 0) {
      await yieldToEventLoop()
    }
  }
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

export function sameTemporaryArchiveFiles(
  first: TemporaryArchiveFile[],
  second: TemporaryArchiveFile[]
): boolean {
  return (
    first.length === second.length &&
    first.every(
      (entry, index) =>
        entry.path === second[index].path &&
        entry.identity === second[index].identity &&
        entry.target === second[index].target
    )
  )
}

export async function copyTemporaryArchivePayload(
  source: string,
  destination: string,
  reserve: number
): Promise<void> {
  const info = await lstat(source)
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Archive source must be a regular file')
  }
  const device = (await lstat(dirname(destination))).dev
  const volume = await statfs(dirname(destination))
  const pending = reservedCopyBytes.get(device) ?? 0
  if (volume.bavail * volume.bsize - pending - info.size < reserve) {
    throw new Error('Not enough disk reserve to preserve this checkout')
  }
  reservedCopyBytes.set(device, pending + info.size)
  const temporary = `${destination}.partial-${randomUUID()}`
  try {
    await copyFile(source, temporary, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    if ((await temporaryArchiveDigest(source)) !== (await temporaryArchiveDigest(temporary))) {
      throw new Error('Archive payload verification failed')
    }
    await chmod(temporary, 0o600)
    const handle = await open(temporary, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(temporary, destination)
    await syncDirectory(dirname(destination))
  } finally {
    await rm(temporary, { force: true })
    reservedCopyBytes.set(device, (reservedCopyBytes.get(device) ?? info.size) - info.size)
  }
}

export async function preserveTemporaryArchiveFiles(
  root: string,
  archive: string,
  files: TemporaryArchiveFile[],
  reserve: number,
  stopped: () => boolean
): Promise<void> {
  await temporaryArchiveDirectory(join(archive, 'files'))
  await mapWithConcurrencyUntilFailure(files, 8, async (file) => {
    if (stopped()) {
      throw new Error('Checkout preservation was cancelled')
    }
    if (file.kind !== 'file') {
      return
    }
    const source = join(root, file.path)
    const digest = await temporaryArchiveDigest(source)
    await temporaryArchiveDirectory(join(archive, 'files', digest.slice(0, 2)))
    const target = join(archive, 'files', digest.slice(0, 2), digest)
    const exists = await lstat(target).catch(() => null)
    if (!exists) {
      await copyTemporaryArchivePayload(source, target, reserve)
    }
    if ((await temporaryArchiveDigest(target)) !== digest) {
      throw new Error('Preserved file is corrupt')
    }
    file.digest = digest
  })
}

export function checkedTemporaryArchivePath(root: string, part: string): string {
  if (
    part &&
    (part.split('/').some((segment) => !segment || segment === '.' || segment === '..') ||
      /^[a-zA-Z]:/.test(part) ||
      part.includes('\0'))
  ) {
    throw new Error('Invalid archive relative path')
  }
  const target = join(root, part)
  const difference = relative(root, target)
  if (
    isAbsolute(part) ||
    part.includes('\\') ||
    difference === '..' ||
    difference.startsWith(`..${sep}`)
  ) {
    throw new Error('Archive path escapes restoration directory')
  }
  return target
}

export function validateTemporaryArchiveFiles(root: string, files: TemporaryArchiveFile[]): void {
  const indexed = new Map(files.map((file) => [file.path, file]))
  if (
    indexed.size !== files.length ||
    indexed.get('')?.kind !== 'directory' ||
    indexed.get('.git')?.kind !== 'directory' ||
    indexed.get('.git/objects')?.kind !== 'directory'
  ) {
    throw new Error('Archive directory structure is invalid')
  }
  for (const file of files) {
    checkedTemporaryArchivePath(root, file.path)
    const segments = file.path.split('/')
    for (let index = 1; index < segments.length; index++) {
      if (indexed.get(segments.slice(0, index).join('/'))?.kind !== 'directory') {
        throw new Error('Archive path has a non-directory ancestor')
      }
    }
    if (file.path.startsWith('.git/objects/')) {
      throw new Error('Recovery objects must use the verified archive')
    }
  }
}

export async function restoreTemporaryArchiveFiles(
  root: string,
  archive: string,
  files: TemporaryArchiveFile[]
): Promise<void> {
  validateTemporaryArchiveFiles(root, files)
  await mkdir(root, { mode: 0o700 })
  for (const file of files
    .filter((entry) => entry.kind === 'directory')
    .sort((a, b) => a.path.length - b.path.length)) {
    const target = checkedTemporaryArchivePath(root, file.path)
    if (file.path) {
      await mkdir(target, { mode: 0o700 })
    }
  }
  await mapWithConcurrencyUntilFailure(files, 8, async (file) => {
    const target = checkedTemporaryArchivePath(root, file.path)
    if (file.kind === 'file') {
      if (!file.digest || !/^[0-9a-f]{64}$/.test(file.digest)) {
        throw new Error('Invalid preserved file digest')
      }
      const source = join(archive, 'files', file.digest.slice(0, 2), file.digest)
      if ((await temporaryArchiveDigest(source)) !== file.digest) {
        throw new Error('Preserved file is corrupt')
      }
      await copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
      await chmod(target, file.mode)
    } else if (file.kind === 'symlink') {
      if (file.target === undefined) {
        throw new Error('Missing symlink target')
      }
      await symlink(file.target, target)
    }
  })
  for (const file of files
    .filter((entry) => entry.kind === 'directory')
    .sort((a, b) => b.path.length - a.path.length)) {
    await chmod(checkedTemporaryArchivePath(root, file.path), file.mode)
  }
}
