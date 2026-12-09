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

// Mirrors the main-side expansion: the literal ref, or the member's remote-prefixed form.
function overrideExists(refs: readonly string[], override: string, remote: string): boolean {
  const accepted = new Set([override, `${remote}/${override}`])
  return refs.some((ref) => accepted.has(ref) || accepted.has(branchRefLabel(ref)))
}

/** Returns ids of members whose override names no branch in their own repo; unsearchable members are skipped. */
export async function findUnknownMemberBaseBranches(args: FindUnknownArgs): Promise<Set<string>> {
  const unknown = new Set<string>()
  await Promise.all(
    args.members.map(async (member) => {
      const override = args.overrides[member.id]?.trim()
      const hostId = member.repoId ? args.resolveHostId(member.repoId) : null
      if (!override || !member.repoId || !hostId) {
        return
      }
      try {
        const refs = await args.search(hostId, member.repoId, override, REPO_SEARCH_REFS_MAX_LIMIT)
        if (!overrideExists(refs, override, member.defaultRemote?.trim() || 'origin')) {
          unknown.add(member.id)
        }
      } catch {
        // An unreachable host is not proof of a typo; creation still rejects an unresolved ref.
      }
    })
  )
  return unknown
}
