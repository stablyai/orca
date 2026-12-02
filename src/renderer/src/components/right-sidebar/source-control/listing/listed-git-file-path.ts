import { joinPath } from '@/lib/path'
import {
  composeQuickOpenText,
  NON_ASCII
} from '../../../../../../shared/quick-open/quick-open-path-search'
import type { FilesystemApi } from '../../../../../../preload/api/filesystem/filesystem-api'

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
