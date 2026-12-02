import { joinPath } from '@/lib/path'
import type { FilesystemApi } from '../../../../../../preload/api/filesystem/filesystem-api'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

export function isLocalWorktreeEdit(file: OpenFile, worktreeId: string): boolean {
  const executionHostId = file.operationProvenance?.generation.route.executionHostId
  return (
    file.worktreeId === worktreeId &&
    file.mode === 'edit' &&
    !file.runtimeEnvironmentId &&
    !file.externalSshTargetId &&
    (!executionHostId || executionHostId === 'local')
  )
}

export async function matchesListedFilePath(
  fs: Pick<FilesystemApi['fs'], 'stat'>,
  listedPath: string,
  otherPath: string
): Promise<boolean> {
  const listed = listedPath.split('/')
  const other = otherPath.split('/')
  const difference = other.findIndex((part, index) => part !== listed[index])
  if (difference < 1) {
    return false
  }
  const parent = other.slice(0, difference).join('/') || '/'
  const relative = await resolveListedGitFilePath(fs, parent, other.slice(difference).join('/'))
  return joinPath(parent, relative) === listedPath
}

const lookups = new WeakMap<Pick<FilesystemApi['fs'], 'stat'>, Map<string, Promise<string>>>()

export function resolveListedGitFilePath(
  fs: Pick<FilesystemApi['fs'], 'stat'>,
  worktreePath: string,
  gitPath: string
): Promise<string> {
  let pending = lookups.get(fs)
  if (!pending) {
    pending = new Map()
    lookups.set(fs, pending)
  }
  const key = JSON.stringify([worktreePath, gitPath])
  const existing = pending.get(key)
  if (existing) {
    return existing
  }
  const lookup = fs
    .stat({ filePath: joinPath(worktreePath, gitPath), unicodeSpellingRoot: worktreePath })
    .then(
      ({ listedUnicodePath }) => listedUnicodePath ?? gitPath,
      () => gitPath
    )
    .finally(() => pending.delete(key))
  pending.set(key, lookup)
  return lookup
}
