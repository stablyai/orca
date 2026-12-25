import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorktreeHeadIdentity } from '../../../../shared/worktree/types'
import { mapWithConcurrency } from '../../../../shared/concurrency/map-with-concurrency'
import {
  BACKGROUND_WORKTREE_FS_CONCURRENCY,
  BACKGROUND_WORKTREE_FS_PRIORITY,
  withBackgroundWorktreeFsSlot
} from '../../../lib/worktree-background-fs-semaphore'
import type { PackedRefsLookup } from '../../../git/refs/resolution/packed-refs-parser'
import { headIdentityEntryKey } from './worktree-head-identity-scope'

const MAX_LOOSE_REFS_DEPTH = 16

/** Cache scoped identities; unresolved reads must retry rather than becoming permanent misses. */
export type WorktreeHeadIdentityCache = {
  entries: Map<string, WorktreeHeadIdentity>
  /** Retain last verified identities for unreadable entries and retry them next pass. */
  unverified: Set<string>
  entryNames: string[] | null
  primary: WorktreeHeadIdentity | null
  primaryUnverified: boolean
}

export function createWorktreeHeadIdentityCache(): WorktreeHeadIdentityCache {
  return {
    entries: new Map(),
    unverified: new Set(),
    entryNames: null,
    primary: null,
    primaryUnverified: false
  }
}

/**
 * The cache keeps HEAD's symref target so packed-refs passes can still re-resolve it; only local
 * branches leave the reader as a branch, and any other ref reads as detached.
 */
export function publishedHeadIdentity(identity: WorktreeHeadIdentity): WorktreeHeadIdentity {
  return identity.branch === null || identity.branch.startsWith('refs/heads/')
    ? identity
    : { ...identity, branch: null }
}

// Shared branches can move without sibling reflog events; replay resolved refs onto cached siblings, evicting unresolved ones.
function retargetCachedIdentity(
  identity: WorktreeHeadIdentity,
  resolved: ReadonlyMap<string, string | null>
): WorktreeHeadIdentity | null {
  if (identity.branch === null || !resolved.has(identity.branch)) {
    return identity
  }
  const oid = resolved.get(identity.branch) ?? null
  return oid === null ? null : { ...identity, head: oid }
}

export function applyResolvedRefOids(
  cache: WorktreeHeadIdentityCache,
  resolved: ReadonlyMap<string, string | null>,
  evictedEntryKeys?: Set<string>
): void {
  if (resolved.size === 0) {
    return
  }
  for (const [name, identity] of cache.entries) {
    const next = retargetCachedIdentity(identity, resolved)
    if (next === null) {
      cache.entries.delete(name)
      evictedEntryKeys?.add(headIdentityEntryKey(name))
    } else if (next !== identity) {
      cache.entries.set(name, next)
    }
  }
  if (cache.primary) {
    cache.primary = retargetCachedIdentity(cache.primary, resolved)
  }
}

/** Folded keys of loose `refs/heads` refs (macOS/Windows open equivalent spellings); null on transient error. */
async function collectLooseHeadRefKeys(commonDirPath: string): Promise<Set<string> | null> {
  const headsRoot = join(commonDirPath, 'refs', 'heads')
  const loose = new Set<string>()
  const walk = async (dir: string, prefix: string, depth: number): Promise<boolean> => {
    if (depth > MAX_LOOSE_REFS_DEPTH) {
      return false
    }
    let entries
    try {
      entries = await withBackgroundWorktreeFsSlot(() => readdir(dir, { withFileTypes: true }), {
        priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
        scopeKey: commonDirPath
      })
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT'
    }
    for (const entry of entries) {
      if (entry.name.endsWith('.lock')) {
        continue
      }
      const refName = `${prefix}/${entry.name}`
      if (entry.isDirectory()) {
        if (!(await walk(join(dir, entry.name), refName, depth + 1))) {
          return false
        }
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        loose.add(headIdentityEntryKey(refName))
      }
    }
    return true
  }
  return (await walk(headsRoot, 'refs/heads', 0)) ? loose : null
}

/**
 * Re-resolve distinct branch refs for cached identities during a packed-refs update. Packed-only refs
 * resolve in memory; any folded loose match reads loose-first, as Git's loose refs shadow packed-refs.
 */
export async function resolveCachedBranchRefs<TUnreadable extends symbol>(args: {
  commonDirPath: string
  entries: ReadonlyMap<string, WorktreeHeadIdentity>
  skippedNames: ReadonlySet<string>
  resolved: Map<string, string | null>
  asObjectId: (value: string | null | undefined) => string | null
  packedRefs: () => Promise<PackedRefsLookup | TUnreadable>
  resolveRefToOid: (
    commonDirPath: string,
    ref: string,
    packedRefs: () => Promise<PackedRefsLookup | TUnreadable>
  ) => Promise<string | null | TUnreadable>
}): Promise<Set<string>> {
  const {
    commonDirPath,
    entries,
    skippedNames,
    resolved,
    asObjectId,
    packedRefs,
    resolveRefToOid
  } = args
  const namesByRef = new Map<string, string[]>()
  for (const [name, identity] of entries) {
    if (skippedNames.has(name) || identity.branch === null || resolved.has(identity.branch)) {
      continue
    }
    const list = namesByRef.get(identity.branch)
    if (list) {
      list.push(name)
    } else {
      namesByRef.set(identity.branch, [name])
    }
  }
  const unreadableEntries = new Set<string>()
  if (namesByRef.size === 0) {
    return unreadableEntries
  }
  const looseHeadRefKeys = await collectLooseHeadRefKeys(commonDirPath)
  const fallbackRefs: string[] = []
  const packedCandidateRefs: string[] = []
  for (const ref of namesByRef.keys()) {
    if (
      looseHeadRefKeys !== null &&
      ref.startsWith('refs/heads/') &&
      !looseHeadRefKeys.has(headIdentityEntryKey(ref))
    ) {
      packedCandidateRefs.push(ref)
    } else {
      fallbackRefs.push(ref)
    }
  }
  if (packedCandidateRefs.length > 0) {
    const packed = await packedRefs()
    if (typeof packed === 'symbol') {
      for (const ref of packedCandidateRefs) {
        for (const name of namesByRef.get(ref) ?? []) {
          unreadableEntries.add(name)
        }
      }
    } else {
      for (const ref of packedCandidateRefs) {
        const oid = asObjectId(packed.get(ref))
        if (oid !== null) {
          resolved.set(ref, oid)
        } else {
          // Verify a packed miss directly before evicting; a loose ref may have appeared after the walk.
          fallbackRefs.push(ref)
        }
      }
    }
  }
  if (fallbackRefs.length > 0) {
    const oids = await mapWithConcurrency(fallbackRefs, BACKGROUND_WORKTREE_FS_CONCURRENCY, (ref) =>
      withBackgroundWorktreeFsSlot(() => resolveRefToOid(commonDirPath, ref, packedRefs), {
        priority: BACKGROUND_WORKTREE_FS_PRIORITY.background,
        scopeKey: commonDirPath
      })
    )
    fallbackRefs.forEach((ref, index) => {
      const oid = oids[index]
      if (typeof oid === 'symbol') {
        for (const name of namesByRef.get(ref) ?? []) {
          unreadableEntries.add(name)
        }
        return
      }
      resolved.set(ref, oid)
    })
  }
  return unreadableEntries
}
