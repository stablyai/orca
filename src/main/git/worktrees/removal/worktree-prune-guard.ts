// Shared worktree admin-link readers for Windows/WSL Git compatibility checks.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'

/**
 * Each linked worktree's admin entry and its `gitdir` link; none when the folder is missing.
 * `unread`: whether a folder or link that can't be read is left out or throws.
 */
export async function readWorktreeLinks(
  adminRoot: string,
  unread: 'skip' | 'throw' = 'skip'
): Promise<{ entry: string; link: string }[]> {
  const orWhenAbsent =
    <T>(nothing: T) =>
    (error: unknown): T => {
      if (unread === 'throw' && !isDefinitiveAbsence(error)) {
        throw error
      }
      return nothing
    }
  const entries = (await readdir(adminRoot).catch(orWhenAbsent<string[]>([]))).map((name) =>
    join(adminRoot, name)
  )
  const links = await Promise.all(
    entries.map(async (entry) => ({
      entry,
      link: await readFile(join(entry, 'gitdir'), 'utf8').then(
        (text) => text.trim(),
        orWhenAbsent('')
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
