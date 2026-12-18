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
    for (let path = leaf; path !== dirname(path) && !entries.has(path); path = dirname(path)) {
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

export function sameCheckoutStamp(a?: CheckoutStamp, b?: CheckoutStamp): boolean {
  if (!a || !b) {
    return a === b
  }
  if (a.size !== b.size) {
    return false
  }
  for (const [path, before] of a) {
    const after = b.get(path)
    if (!after || before.key !== after.key) {
      return false
    }
    // A directory rename changes ctime alone. Child activity, such as index.lock, also
    // changes mtime and can legitimately affect more than one directory in the chain.
    if (before.changed !== after.changed && before.modified === after.modified) {
      return false
    }
  }
  return true
}
