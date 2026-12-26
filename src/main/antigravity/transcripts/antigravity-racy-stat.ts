// Stat-based change detection that stays correct when a same-size rewrite lands within one mtime tick.

import { createHash } from 'node:crypto'
import { DIFF_STAMP_RACY_WRITE_MARGIN_MS } from '../../git/source-control/input-stamps/worktree-diff-stamp'

/** contentHash is kept only while the cached mtime was too recent to prove the content unchanged. */
export type CachedFileStat = { mtimeMs: number; size: number; contentHash?: string }

type FileStat = { mtimeMs: number; size: number }

/** True when the cached stat alone proves the file unchanged, so it need not be read. */
export function isStatCleanUnchanged(st: FileStat, prev: CachedFileStat | undefined): boolean {
  return (
    prev !== undefined &&
    prev.contentHash === undefined &&
    st.mtimeMs === prev.mtimeMs &&
    st.size === prev.size
  )
}

/**
 * Classifies text read after isStatCleanUnchanged failed. statStartedAt is Date.now() taken before
 * stat(), so a write after it is always treated as racy. An unchanged result carries a stat only
 * once the cache entry differs, i.e. when the mtime has aged out of the racy window.
 */
export function classifyReadAgainstCache(
  st: FileStat,
  prev: CachedFileStat | undefined,
  text: string,
  statStartedAt: number
): { kind: 'unchanged'; stat?: CachedFileStat } | { kind: 'changed'; stat: CachedFileStat } {
  const verifiesPrevHash =
    prev?.contentHash !== undefined && st.mtimeMs === prev.mtimeMs && st.size === prev.size
  const racy = st.mtimeMs >= statStartedAt - DIFF_STAMP_RACY_WRITE_MARGIN_MS
  const contentHash =
    verifiesPrevHash || racy ? createHash('sha256').update(text).digest('base64') : undefined
  const stat: CachedFileStat = racy
    ? { mtimeMs: st.mtimeMs, size: st.size, contentHash }
    : { mtimeMs: st.mtimeMs, size: st.size }
  if (!verifiesPrevHash || contentHash !== prev?.contentHash) {
    return { kind: 'changed', stat }
  }
  return racy ? { kind: 'unchanged' } : { kind: 'unchanged', stat }
}
