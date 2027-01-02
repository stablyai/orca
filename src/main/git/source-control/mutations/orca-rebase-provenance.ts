/**
 * What Orca's own locked rebase proved before Git ran: the branch's upstream tip was already part
 * of the pre-rebase branch, so after the rebase the remote only holds old copies of our commits.
 * Kept in memory per worktree and bound to the paused run's incarnation; a restart forgets it,
 * which fails closed (Pull and Sync stay offered).
 */
type OrcaRebaseProvenance = {
  branch: string
  integratedUpstreamOid: string
  incarnation: string
}

const provenanceByWorktree = new Map<string, OrcaRebaseProvenance>()

export function recordOrcaRebaseProvenance(
  worktreePath: string,
  provenance: OrcaRebaseProvenance
): void {
  provenanceByWorktree.set(worktreePath, provenance)
}

/** Hands back the proof only for the same paused run on the same branch, then forgets it. */
export function takeOrcaRebaseProvenance(
  worktreePath: string,
  branch: string | null,
  incarnation: string | null
): string | null {
  const provenance = provenanceByWorktree.get(worktreePath)
  provenanceByWorktree.delete(worktreePath)
  if (!provenance || provenance.branch !== branch || provenance.incarnation !== incarnation) {
    return null
  }
  return provenance.integratedUpstreamOid
}

// Each worktree's last Orca rebase: the remote tip its branch already contained. While that is still the tip,
// the remote holds only old copies, whoever finished the rebase and however its conflicts were resolved.
const rebasedUpstreamByWorktree = new Map<string, { branch: string; upstreamOid: string }>()

export function recordOrcaRebasedUpstream(
  worktreePath: string,
  rebased: { branch: string; upstreamOid: string }
): void {
  rebasedUpstreamByWorktree.set(worktreePath, rebased)
}

export function orcaRebasedBranch(
  worktreePath: string,
  upstreamOid: string | undefined
): string | null {
  const rebased = rebasedUpstreamByWorktree.get(worktreePath)
  return rebased && rebased.upstreamOid === upstreamOid ? rebased.branch : null
}
