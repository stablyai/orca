import type { Dirent } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { isDescendantOrEqualExact } from '../../filesystem/local-file-io/filesystem-path-containment'

/**
 * Follows directory links one level below a session root, such as a Claude project folder the
 * user moved to a NAS share and linked back into `~/.claude/projects`. Links deeper in the tree
 * stay unfollowed, so a walk cannot loop or wander outside what the user linked in.
 */
export class SessionRootChildLinks {
  private readonly followed = new Set<string>()
  private rootRealPath: Promise<string | null> | undefined

  constructor(private readonly rootDir: string) {}

  /** True when `entry` is a link to a directory the walk has not reached through another name. */
  async shouldFollow(entry: Dirent, linkPath: string): Promise<boolean> {
    // WSL shares are read from Windows, which cannot follow a link inside the distro.
    if (!entry.isSymbolicLink() || isWslUncPath(linkPath)) {
      return false
    }
    let target: string
    try {
      target = await realpath(linkPath)
      if (!(await stat(target)).isDirectory()) {
        return false
      }
    } catch {
      // Dangling or unreadable link: nothing to list.
      return false
    }
    const root = await this.realRoot()
    // A target inside the root is already walked under its own name. Both sides are realpaths,
    // so the spelled comparison is enough and stays off the synchronous case-fold check.
    if (root !== null && isDescendantOrEqualExact(target, root)) {
      return false
    }
    if (this.followed.has(target)) {
      return false
    }
    this.followed.add(target)
    return true
  }

  private realRoot(): Promise<string | null> {
    this.rootRealPath ??= realpath(this.rootDir).catch(() => null)
    return this.rootRealPath
  }
}
