import type { ProjectMember } from '../../../../../shared/project/project-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { branchRefLabel } from '../../../../../shared/git/refs/branch-ref-label'
import { REPO_SEARCH_REFS_MAX_LIMIT } from '../../../../../shared/git/refs/repo-search-limits'

type MemberRefSearch = (
  hostId: ExecutionHostId,
  repoId: string,
  query: string,
  limit: number
) => Promise<string[]>

type FindUnknownArgs = {
  members: readonly ProjectMember[]
  overrides: Readonly<Record<string, string>>
  resolveHostId: (repoId: string) => ExecutionHostId | null
  search: MemberRefSearch
}

// A commit id or an explicit tag ref can be a valid base but never shows up in a branch search.
const UNSEARCHABLE_BASE_PATTERN = /^(?:[0-9a-f]{7,64}|refs\/tags\/.+)$/i

// Mirrors the main-side expansion: the literal ref, or the member's remote-prefixed form.
function overrideExists(refs: readonly string[], override: string, remote: string): boolean {
  const accepted = new Set([override, `${remote}/${override}`])
  return refs.some((ref) => accepted.has(ref) || accepted.has(branchRefLabel(ref)))
}

/** Returns ids of members whose override names no branch in their own repo.
 *  Commit ids, explicit tag refs, truncated or empty results and failed searches are inconclusive, never flagged. */
export async function findUnknownMemberBaseBranches(args: FindUnknownArgs): Promise<Set<string>> {
  const unknown = new Set<string>()
  await Promise.all(
    args.members.map(async (member) => {
      const override = args.overrides[member.id]?.trim()
      const hostId = member.repoId ? args.resolveHostId(member.repoId) : null
      if (!override || !member.repoId || !hostId || UNSEARCHABLE_BASE_PATTERN.test(override)) {
        return
      }
      try {
        const refs = await args.search(
          hostId,
          member.repoId,
          branchRefLabel(override),
          REPO_SEARCH_REFS_MAX_LIMIT
        )
        if (overrideExists(refs, override, member.defaultRemote?.trim() || 'origin')) {
          return
        }
        // A full page may have cut the match off; an empty one may be a failed read, not a typo.
        if (refs.length >= REPO_SEARCH_REFS_MAX_LIMIT) {
          return
        }
        if (refs.length === 0 && (await args.search(hostId, member.repoId, '', 1)).length === 0) {
          return
        }
        unknown.add(member.id)
      } catch {
        // An unreachable host is not proof of a typo; creation still rejects an unresolved ref.
      }
    })
  )
  return unknown
}
