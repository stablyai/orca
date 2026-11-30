import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'

const LOCAL_HOST_IDENTITY_PREFIX = `${LOCAL_EXECUTION_HOST_ID}|`

export type MetadataAliasEntry = readonly [alias: string, identityKeys: string[]]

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
