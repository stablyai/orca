import { lstat, realpath } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import type { SearchOptionsLike } from '../../shared/file-search/text-search'
import { windowsFsPath } from '../wsl/filesystem/wsl-unc-drive-fs-path'
import { nestedWorktreesToSkip } from './nested-worktree-prefixes'

const REPOSITORY_CHECK_TIMEOUT_MS = 2_000

type ScopeRequest = Parameters<typeof nestedWorktreesToSkip>[0]

/** What a text search of this root leaves out, read from the repository around it. */
export async function textSearchScope(
  request: ScopeRequest
): Promise<Pick<SearchOptionsLike, 'excludePathPrefixes' | 'outsideRepository'>> {
  const [excludePathPrefixes, outsideRepository] = await Promise.all([
    nestedWorktreesToSkip(request),
    // rg inside WSL sees other paths than Node does.
    request.wslDistroForOutput
      ? false
      : withTimeout(
          isOutsideRepository(request.rootPath).catch(() => false),
          REPOSITORY_CHECK_TIMEOUT_MS,
          false
        )
  ])
  return { excludePathPrefixes, outsideRepository }
}

/** Mirrors rg: any `.git` or `.jj` at or above the root puts it in a repository. */
async function isOutsideRepository(rootPath: string): Promise<boolean> {
  let folder = await realpath(windowsFsPath(rootPath))
  for (;;) {
    for (const marker of ['.git', '.jj']) {
      try {
        await lstat(join(folder, marker))
        return false
      } catch (error) {
        if (!isDefinitiveAbsence(error)) {
          return false
        }
      }
    }
    const parent = dirname(folder)
    if (parent === folder) {
      return true
    }
    folder = parent
  }
}
