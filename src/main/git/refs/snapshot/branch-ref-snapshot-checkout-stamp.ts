import type { BigIntStats } from 'node:fs'
import { lstat, readlink, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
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
  const paths = new Set([marker, gitDir, commonDir])
  if (gitDir !== commonDir) {
    paths.add(join(gitDir, 'commondir'))
  }
  const entries = new Map<string, Entry>()
  // Bound a changing link chain even if each new target is distinct.
  let linksLeft = 40 * paths.size
  for (const leaf of paths) {
    for (let path = leaf; path !== dirname(path) && !entries.has(path); path = dirname(path)) {
      beforeTouch()
      const info = await lstat(path, { bigint: true })
      const exact = paths.has(path) || !info.isDirectory() || process.platform === 'win32'
      // Keep the root timestamps when the marker has only whole-second precision.
      const coarse = path === root && (entries.get(marker)?.changed ?? 0n) % 1_000_000_000n === 0n
      entries.set(path, stampEntry(info, exact || coarse))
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
    if (before.changed !== after.changed) {
      // Renaming a directory changes its ctime and its parent's entries. Creating a sibling
      // of .git changes the checkout's own contents, leaving its parent and .git intact.
      const parent = dirname(path)
      if (
        before.modified === after.modified ||
        a.get(parent)?.modified !== b.get(parent)?.modified
      ) {
        return false
      }
    }
  }
  return true
}
