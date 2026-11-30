import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'

const LOCAL_HOST_IDENTITY_PREFIX = `${LOCAL_EXECUTION_HOST_ID}|`

export type MetadataAliasEntry = readonly [alias: string, identityKeys: string[]]

function mixFnv1a(hash: number, value: string): number {
  let next = hash
  for (let i = 0; i < value.length; i += 1) {
    next ^= value.charCodeAt(i)
    next = Math.imul(next, 0x01000193)
  }
  return next >>> 0
}

export function fingerprintMetadataRow(meta: WorktreeMeta | undefined): string | null | undefined {
  if (!meta) {
    return undefined
  }
  try {
    let hash = 0x811c9dc5
    for (const [key, value] of Object.entries(meta)) {
      if (value === undefined) {
        continue
      }
      hash = mixFnv1a(hash, key)
      hash = mixFnv1a(hash, ':')
      if (value === null) {
        hash = mixFnv1a(hash, 'n')
      } else if (typeof value === 'string') {
        hash = mixFnv1a(hash, 's')
        hash = mixFnv1a(hash, value)
      } else if (typeof value === 'number') {
        hash = mixFnv1a(hash, 'd')
        hash = mixFnv1a(hash, String(value))
      } else if (typeof value === 'boolean') {
        hash = mixFnv1a(hash, value ? 't' : 'f')
      } else {
        hash = mixFnv1a(hash, 'o')
        hash = mixFnv1a(hash, JSON.stringify(value))
      }
      hash = mixFnv1a(hash, ';')
    }
    return hash.toString(16).padStart(8, '0')
  } catch {
    return null
  }
}

export function collectLocalRepoCandidatesAndAliases(
  state: PersistedState,
  repoPrefix: string,
  candidateIds: Set<string>
): Map<string, MetadataAliasEntry[]> {
  const aliasesByWorktreeId = new Map<string, MetadataAliasEntry[]>()
  const aliases = state.worktreeIdentityAliases
  if (!aliases) {
    return aliasesByWorktreeId
  }
  const localRepoPrefix = `${LOCAL_HOST_IDENTITY_PREFIX}${repoPrefix}`
  const deferredMatches: (readonly [string, MetadataAliasEntry])[] = []
  for (const alias in aliases) {
    if (!Object.hasOwn(aliases, alias)) {
      continue
    }
    const isLocal = alias.startsWith(localRepoPrefix)
    const sep = alias.indexOf('|')
    const hasSuffix = isLocal || (sep !== -1 && alias.startsWith(repoPrefix, sep + 1))
    const hasDirect = !isLocal && alias.startsWith(repoPrefix)
    if (!hasSuffix && !hasDirect) {
      continue
    }
    const entry: MetadataAliasEntry = [alias, aliases[alias]!]
    if (isLocal) {
      const worktreeId = alias.slice(LOCAL_HOST_IDENTITY_PREFIX.length)
      candidateIds.add(worktreeId)
      deferredMatches.push([worktreeId, entry])
      continue
    }
    if (hasDirect) {
      deferredMatches.push([alias, entry])
    }
    if (hasSuffix) {
      const suffix = alias.slice(sep + 1)
      if (suffix !== alias) {
        deferredMatches.push([suffix, entry])
      }
    }
  }
  for (const [worktreeId, entry] of deferredMatches) {
    if (!candidateIds.has(worktreeId)) {
      continue
    }
    const list = aliasesByWorktreeId.get(worktreeId)
    if (list) {
      list.push(entry)
    } else {
      aliasesByWorktreeId.set(worktreeId, [entry])
    }
  }
  return aliasesByWorktreeId
}
