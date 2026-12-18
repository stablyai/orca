import type { BigIntStats } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { getErrorCode } from '../../worktrees/worktree-operation-options'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'

type Entry = { key: string; changed: bigint; modified: bigint }
export type CheckoutStamp = ReadonlyMap<string, Entry>

// Git follows the original gitfile and commondir paths, including links outside the checkout.
export async function readCheckoutStamp(
  root: string,
  gitDir: string,
  commonDir: string,
  beforeTouch: () => void
): Promise<CheckoutStamp> {
  const marker = join(root, '.git')
  // Even a commondir containing "." can redirect the next read.
  const pointer = join(gitDir, 'commondir')
  const paths = new Set([marker, gitDir, commonDir, pointer])
  const entries = new Map<string, Entry>()
  // Bound a changing link chain even if each new target is distinct.
  let linksLeft = 40 * paths.size
  for (const leaf of paths) {
    // Include the filesystem root to detect renames of its immediate children.
    for (let path = leaf; !entries.has(path); path = dirname(path)) {
      beforeTouch()
      const info = await lstat(path, { bigint: true }).catch((error: unknown) => {
        if (path === pointer && gitDir === commonDir && getErrorCode(error) === 'ENOENT') {
          return null
        }
        throw error
      })
      if (!info) {
        break
      }
      // Retain a conservative root stamp on Windows and for coarse marker timestamps.
      const strictRoot =
        path === root &&
        (process.platform === 'win32' ||
          (entries.get(marker)?.changed ?? 0n) % 1_000_000_000n === 0n)
      entries.set(path, stampEntry(info, !info.isDirectory() || strictRoot))
      if (info.isSymbolicLink()) {
        if (--linksLeft < 0) {
          throw new Error('Too many links in project Git metadata')
        }
        beforeTouch()
        const target = await readlink(path)
        beforeTouch()
        paths.add(resolve(await realpath(dirname(path)), target))
      }
    }
  }
  return entries
}

function stampEntry(info: BigIntStats, exact: boolean): Entry {
  return {
    key: exact
      ? fileStatSignature(info)
      : `${info.dev}:${info.ino}:${info.birthtimeNs}:${info.mode}`,
    changed: info.ctimeNs,
    modified: info.mtimeNs
  }
}

export function compareCheckoutStamps(
  before?: CheckoutStamp,
  after?: CheckoutStamp
): 'stable' | 'changed' | 'confirm' {
  if (!before || !after) {
    return before === after ? 'stable' : 'changed'
  }
  if (before.size !== after.size) {
    return 'changed'
  }
  let confirm = false
  for (const [path, entry] of before) {
    const next = after.get(path)
    if (!next || entry.key !== next.key) {
      return 'changed'
    }
    if (entry.modified !== next.modified) {
      // A rename also changes the parent. Ignore isolated writes in shared ancestors.
      const parent = dirname(path)
      confirm ||= parent !== path && before.get(parent)?.modified !== after.get(parent)?.modified
    } else if (entry.changed !== next.changed) {
      return 'changed'
    }
  }
  return confirm ? 'confirm' : 'stable'
}
