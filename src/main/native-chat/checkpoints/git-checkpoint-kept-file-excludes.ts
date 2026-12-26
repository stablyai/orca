import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import { findEnclosingGitDir } from '../../git/source-control/resolve-git-dir'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  excludeBlock,
  fromExcludeRule,
  toExcludeRule,
  updateExcludeBlock
} from '../../git/worktrees/content-paths/shared-link-excludes'

const KEPT_BY_REWIND = excludeBlock('files kept by a rewind')

async function isInAnyCheckout(checkouts: readonly string[], path: string): Promise<boolean> {
  for (const checkout of checkouts) {
    try {
      await lstat(join(checkout, path))
      return true
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        return true
      }
    }
  }
  return false
}

/** Keep what a rewind left in place ignored: no checkpoint held it, and the rewound `.gitignore` can name its old path. */
export async function excludeFilesKeptByRewind(input: {
  cwd: string
  wslDistro: string | undefined
  /** The workspace's path from the repository root: `''` or `sub/`. */
  cwdPrefix: string
  /** From the workspace: files, and whole folders as `dir/`. */
  keptPaths: readonly string[]
}): Promise<void> {
  const { cwd, wslDistro } = input
  const added = input.keptPaths
    .filter((kept) => !/[\r\n]/.test(kept))
    .map((kept) => toExcludeRule(`${input.cwdPrefix}${kept}`))
  try {
    const git = await findEnclosingGitDir(cwd, { wslDistro })
    if (!git) {
      return
    }
    await updateExcludeBlock(git.commonDir, KEPT_BY_REWIND, async (rules) => {
      const listing = { wslDistro, includeCreatePreparations: true }
      const worktrees =
        rules.length > 0 ? await listWorktreesStrict(cwd, listing).catch(() => null) : null
      const roots = worktrees?.map(
        ({ path }) => resolveWorktreeHostPath(path, { wslDistro }) ?? path
      )
      const current: string[] = []
      for (const rule of rules) {
        // `info/exclude` is shared: a rule goes once its path is gone from every checkout.
        if (!roots || (await isInAnyCheckout(roots, fromExcludeRule(rule)))) {
          current.push(rule)
        }
      }
      return [...new Set([...current, ...added])]
    })
  } catch (error) {
    console.warn('[rewind-checkpoint] Failed to ignore files kept by a rewind:', error)
  }
}
