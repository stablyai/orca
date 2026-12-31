import type { BigIntStats } from 'node:fs'
import { join, resolve } from 'node:path'
import { openDirectory } from '#shared/open-directory'
import { lstat, lstatBigInt } from '../../filesystem/asar-transparent-fs'
import { canonicalWorktreePath } from '../../git/worktrees/catalog/worktree-path-comparison'

const MAX_ENTRIES = 200_000

export type ReclaimableWorkspaceTarget = { path: string; excludePaths: readonly string[] }

function diskBytes({ blocks, size }: BigIntStats): bigint {
  return blocks == null ? size : blocks * 512n
}

export async function measureWorkspaceReclaimableBytes(
  target: ReclaimableWorkspaceTarget,
  deadline: number
): Promise<number | null> {
  if (performance.now() >= deadline) {
    return null
  }
  try {
    const root = resolve(target.path)
    const stats = await lstatBigInt(root)
    if (!stats.isDirectory()) {
      return null
    }
    const excluded = new Set(target.excludePaths.map((path) => canonicalWorktreePath(path)))
    const linked = new Map<string, { links: bigint; bytes: bigint; seen: bigint }>()
    const pending = [root]
    let bytes = diskBytes(stats)
    let entries = 0
    while (pending.length > 0) {
      const dirPath = pending.pop()!
      for await (const entry of await openDirectory(dirPath)) {
        if (++entries > MAX_ENTRIES || performance.now() >= deadline) {
          return null
        }
        const path = join(dirPath, entry.name)
        const key = canonicalWorktreePath(path)
        if (entry.isSymbolicLink() || excluded.has(key)) {
          continue
        }
        const child = await lstatBigInt(path)
        if (child.isDirectory()) {
          pending.push(path)
          bytes += diskBytes(child)
          const name = process.platform === 'win32' ? entry.name.toLowerCase() : entry.name
          if (name === 'node_modules') {
            // pnpm's virtual store can share cloned blocks even when files have one link.
            const marker = await lstat(join(path, '.modules.yaml')).catch(
              (error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') {
                  throw error
                }
              }
            )
            if (marker) {
              excluded.add(canonicalWorktreePath(join(path, '.pnpm')))
            }
          }
        } else if (child.isFile() && child.nlink === 1n) {
          bytes += diskBytes(child)
        } else if (child.isFile() && child.nlink > 1n && child.ino !== 0n) {
          const inode = `${child.dev}:${child.ino}`
          const usage = linked.get(inode) ?? {
            links: child.nlink,
            bytes: diskBytes(child),
            seen: 0n
          }
          usage.seen++
          linked.set(inode, usage)
        }
      }
    }
    for (const usage of linked.values()) {
      if (usage.seen === usage.links) {
        bytes += usage.bytes
      }
    }
    return performance.now() >= deadline ? null : Number(bytes)
  } catch {
    return null
  }
}
