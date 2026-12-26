// Shared worktree admin-link readers for Windows/WSL Git compatibility checks.
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { getErrorCode } from '../worktree-operation-options'

/** A repository's worktree records could not be read, so nothing may assume it has none. */
export class WorktreeLinksUnreadableError extends Error {
  constructor(
    readonly adminPath: string,
    options?: ErrorOptions
  ) {
    super(`Could not read worktree links at ${adminPath}`, options)
    this.name = 'WorktreeLinksUnreadableError'
  }
}

/** Admin entries and `gitdir` links; rejects on any unreadable directory or record. */
export async function readWorktreeLinks(
  adminRoot: string
): Promise<{ entry: string; link: string }[]> {
  const entries = (
    await readdir(adminRoot).catch((error: unknown) => {
      // Only a listable common directory makes a missing folder a repo without linked worktrees.
      if (getErrorCode(error) !== 'ENOENT') {
        throw error
      }
      return readdir(dirname(adminRoot)).then(() => [])
    })
  ).map((name) => join(adminRoot, name))
  const links = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      link: await readFile(join(entry, 'gitdir'), 'utf8').then(
        (text) => text.trim(),
        (error: unknown) => {
          // A stray file or an entry with no `gitdir` has no link; other read failures fail closed.
          const code = getErrorCode(error)
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            return ''
          }
          throw error
        }
      )
    }))
  )
  return links.filter(({ link }) => link)
}

/**
 * Windows Git writes drive paths and `//server/share` paths; WSL Git writes POSIX paths. A
 * relative link (worktree.useRelativePaths) resolves for both.
 */
export function isForeignLink(link: string, runsInWsl: boolean): boolean {
  const windowsLink = /^[A-Za-z]:[\\/]/.test(link) || /^[\\/]{2}/.test(link)
  return runsInWsl ? windowsLink : link.startsWith('/') && !windowsLink
}
