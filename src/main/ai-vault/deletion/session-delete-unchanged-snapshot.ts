import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AiVaultSessionDeleteRemoval } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import { isENOENT } from '../../filesystem/local-file-io/filesystem-path-containment'

const COMPANION_FILE_LIMIT = 2_000
export type FileSnap = { size: bigint; mtimeNs: bigint }

export const statFileBigInt = (path: string): Promise<FileSnap | 'missing' | null> =>
  lstat(path, { bigint: true }).then(
    (s) => (s.isFile() ? { size: s.size, mtimeNs: s.mtimeNs } : null),
    (e) => (isENOENT(e) ? 'missing' : null)
  )

export async function snapshotRemovals(
  removals: readonly AiVaultSessionDeleteRemoval[],
  signal?: AbortSignal
): Promise<Map<string, FileSnap> | null> {
  const files = new Map<string, FileSnap>()
  let visited = 0
  const add = async (p: string): Promise<boolean> => {
    if (++visited > COMPANION_FILE_LIMIT) {
      return false
    }
    const snap = await statFileBigInt(p)
    if (snap && snap !== 'missing') {
      files.set(p, snap)
    }
    return snap !== null
  }
  for (const r of removals) {
    signal?.throwIfAborted()
    if (r.kind === 'file') {
      if (!(await add(r.path))) {
        return null
      }
      continue
    }
    for (const stack = [r.path]; stack.length > 0;) {
      signal?.throwIfAborted()
      const dir = stack.pop()!
      const entries = await readdir(dir, { withFileTypes: true }).catch((e) =>
        isENOENT(e) ? [] : null
      )
      if (!entries || visited + entries.length > COMPANION_FILE_LIMIT) {
        return null
      }
      for (const entry of entries) {
        const child = join(dir, entry.name)
        if (entry.isDirectory()) {
          if (++visited > COMPANION_FILE_LIMIT) {
            return null
          }
          stack.push(child)
        } else if (!(await add(child))) {
          return null
        }
      }
    }
  }
  return files
}

export const snapsEqual = (
  a: ReadonlyMap<string, FileSnap>,
  b: ReadonlyMap<string, FileSnap>
): boolean =>
  a.size === b.size &&
  [...a].every(([k, v]) => b.get(k)?.size === v.size && b.get(k)?.mtimeNs === v.mtimeNs)
