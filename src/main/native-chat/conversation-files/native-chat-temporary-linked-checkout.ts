import { createHash } from 'node:crypto'
import { lstat, readFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import {
  durableTemporaryArchiveFile,
  preserveTemporaryArchiveFiles,
  sameTemporaryArchiveFiles,
  scanTemporaryArchiveFiles,
  type TemporaryArchiveFile
} from './native-chat-temporary-archive-files.ts'
import type { TemporaryCheckoutSnapshot } from './native-chat-temporary-checkout-inspection.ts'

export type TemporaryArchiveRef = { name: string; oid: string; symbolic: string }

export async function linkedTemporaryCheckoutFiles(
  snapshot: TemporaryCheckoutSnapshot,
  refs: TemporaryArchiveRef[],
  recordDirectory: string,
  archiveDirectory: string,
  reserve: number,
  stopped: () => boolean
): Promise<TemporaryArchiveFile[]> {
  if (!snapshot.administrativeFiles) {
    return snapshot.files
  }
  await preserveTemporaryArchiveFiles(
    snapshot.gitDirectory,
    archiveDirectory,
    snapshot.administrativeFiles,
    reserve,
    stopped
  )
  const files = new Map(
    snapshot.files.filter((file) => file.path !== '.git').map((file) => [file.path, file])
  )
  const directory = (path: string) => {
    if (!files.has(path)) {
      files.set(path, { path, mode: 0o700, kind: 'directory', identity: 'derived' })
    }
  }
  directory('.git')
  directory('.git/objects')
  directory('.git/refs')
  for (const file of snapshot.administrativeFiles) {
    if (
      !file.path ||
      ['commondir', 'gitdir', 'HEAD', 'config', 'objects'].includes(file.path) ||
      file.path.startsWith('objects/')
    ) {
      continue
    }
    files.set(`.git/${file.path}`, { ...file, path: `.git/${file.path}` })
  }
  const configPath = join(snapshot.commonDirectory, 'config')
  const configInfo = await lstat(configPath, { bigint: true })
  if (!configInfo.isFile() || configInfo.isSymbolicLink()) {
    throw new Error('Common Git configuration is unverified')
  }
  const config: TemporaryArchiveFile = {
    path: 'config',
    mode: Number(configInfo.mode & 0o777n),
    kind: 'file',
    identity: `${configInfo.dev}:${configInfo.ino}:${configInfo.size}:${configInfo.mtimeNs}:${configInfo.ctimeNs}`
  }
  await preserveTemporaryArchiveFiles(
    snapshot.commonDirectory,
    archiveDirectory,
    [config],
    reserve,
    stopped
  )
  files.set('.git/config', { ...config, path: '.git/config' })
  const derived = async (path: string, data: string): Promise<void> => {
    const name = `metadata-${createHash('sha256').update(path).digest('hex')}`
    await durableTemporaryArchiveFile(join(recordDirectory, name), data)
    const file: TemporaryArchiveFile = {
      path: name,
      mode: 0o600,
      kind: 'file',
      identity: 'derived'
    }
    await preserveTemporaryArchiveFiles(recordDirectory, archiveDirectory, [file], reserve, stopped)
    files.set(path, { ...file, path })
  }
  if (
    refs.some(
      (ref) =>
        !/^refs\/[^\s\0]+$/.test(ref.name) ||
        !/^[0-9a-f]{40}$/.test(ref.oid) ||
        (ref.symbolic && !/^refs\/[^\s\0]+$/.test(ref.symbolic))
    )
  ) {
    throw new Error('Linked checkout refs cannot be serialized')
  }
  const sorted = refs
    .filter((ref) => !ref.symbolic)
    .sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)))
  await derived(
    '.git/packed-refs',
    `# pack-refs with: sorted\n${sorted.map((ref) => `${ref.oid} ${ref.name}\n`).join('')}`
  )
  for (const ref of refs.filter((entry) => entry.symbolic)) {
    await derived(`.git/${ref.name}`, `ref: ${ref.symbolic}\n`)
  }
  const originalHead = await readFile(join(snapshot.gitDirectory, 'HEAD'), 'utf8')
  const symbolicHead = /^ref: (refs\/[^\s]+)\r?\n?$/.exec(originalHead)
  await derived(
    '.git/HEAD',
    symbolicHead &&
      (!snapshot.head ||
        refs.some((ref) => ref.name === symbolicHead[1] && ref.oid === snapshot.head))
      ? originalHead
      : `${snapshot.head}\n`
  )
  for (const file of files.values()) {
    const parts = file.path.split('/')
    for (let index = 1; index < parts.length; index++) {
      directory(parts.slice(0, index).join('/'))
    }
  }
  return [...files.values()].sort((a, b) => a.path.localeCompare(b.path))
}

export async function disposeArchivedTemporaryWorktree(
  path: string,
  snapshot: TemporaryCheckoutSnapshot,
  signal?: AbortSignal
): Promise<void> {
  const administrativeFiles = snapshot.administrativeFiles
  if (!administrativeFiles) {
    return
  }
  const { buildWorktreeAdminOptions, stageAndDisposeLinkedWorktreeAdminDir } =
    await import('../../git/worktrees/removal/missing-worktree-registration-removal')
  const { adminOptions } = buildWorktreeAdminOptions(snapshot.commonDirectory, { signal })
  const unchanged = async (directory: string): Promise<void> => {
    if (
      !sameTemporaryArchiveFiles(
        administrativeFiles,
        await scanTemporaryArchiveFiles(directory, () => signal?.aborted === true)
      )
    ) {
      throw new Error('Worktree administration changed after archival')
    }
  }
  const assertPathMissing = async (): Promise<void> => {
    const present = await lstat(path).then(
      () => true,
      (error: unknown) => {
        if (
          error instanceof Error &&
          'code' in error &&
          (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        ) {
          return false
        }
        throw error
      }
    )
    if (present) {
      throw new Error('Worktree path reappeared after archival')
    }
  }
  await stageAndDisposeLinkedWorktreeAdminDir({
    repoPath:
      basename(snapshot.commonDirectory) === '.git'
        ? dirname(snapshot.commonDirectory)
        : snapshot.commonDirectory,
    worktreePath: path,
    adminDir: snapshot.gitDirectory,
    adminOptions,
    options: { signal },
    force: false,
    verifyBeforeStage: async () => {
      await assertPathMissing()
      await unchanged(snapshot.gitDirectory)
    },
    verifyAfterStage: assertPathMissing,
    beforeDisposeStaged: unchanged
  })
}
