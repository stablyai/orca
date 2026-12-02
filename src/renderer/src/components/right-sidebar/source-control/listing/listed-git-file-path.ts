import { joinPath } from '@/lib/path'
import {
  composeQuickOpenText,
  NON_ASCII
} from '../../../../../../shared/quick-open/quick-open-path-search'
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
  fs: Pick<FilesystemApi['fs'], 'readDir' | 'pathExists'>,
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

export async function resolveListedGitFilePath(
  fs: Pick<FilesystemApi['fs'], 'readDir' | 'pathExists'>,
  worktreePath: string,
  gitPath: string
): Promise<string> {
  const parts = gitPath.split('/')
  let parentPath = worktreePath
  let changed = false
  try {
    for (const [index, part] of parts.entries()) {
      if (NON_ASCII.test(part)) {
        const entries = await fs.readDir({ dirPath: parentPath, followSymlinks: false })
        if (!entries.some(({ name }) => name === part)) {
          const composedPart = composeQuickOpenText(part)
          const equivalent = entries.filter(
            ({ name }) => composeQuickOpenText(name) === composedPart
          )
          if (equivalent.length !== 1) {
            return gitPath
          }
          parts[index] = equivalent[0].name
          changed = true
        }
      }
      parentPath = joinPath(parentPath, parts[index])
    }
    // On a byte-sensitive volume a missing Git spelling must never redirect to a different entry.
    if (changed && (await fs.pathExists({ filePath: joinPath(worktreePath, gitPath) }))) {
      return parts.join('/')
    }
  } catch {
    // Let the regular editor open surface the filesystem error.
  }
  return gitPath
}
