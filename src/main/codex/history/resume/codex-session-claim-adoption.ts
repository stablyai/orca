import type { ClaimedAgentPtyOwnerRegistry } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { agentSessionClaimsEqual } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import type {
  AgentSessionExecutionClaim,
  AgentSessionOwnerBinding,
  AgentSessionSurfaceBinding
} from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import {
  CodexSessionResumeOwnershipError,
  type CodexSessionResumeOwnership
} from '../../../../shared/agent-session/lifecycle/codex-session-resume-ownership'

/** A recovered claim may only keep its original surface when that is the requested pane. */
export async function prepareCodexSessionClaimAdoption(args: {
  registry: ClaimedAgentPtyOwnerRegistry
  claim: AgentSessionExecutionClaim
  surface: AgentSessionSurfaceBinding
  inspect(owner: AgentSessionOwnerBinding): Promise<CodexSessionResumeOwnership>
  reconcile(): Promise<void>
}): Promise<void> {
  const candidates = args.registry
    .list()
    .filter((owner) => agentSessionClaimsEqual(owner.claim, args.claim))
  if (candidates.length === 0) {
    return
  }
  if (candidates.length !== 1) {
    throw new CodexSessionResumeOwnershipError({ kind: 'blocked', reason: 'unknown' })
  }
  const ownership = await args.inspect(candidates[0])
  if (ownership.kind !== 'ready') {
    throw new CodexSessionResumeOwnershipError(ownership)
  }
  await args.reconcile()
  const remaining = args.registry
    .list()
    .filter((owner) => agentSessionClaimsEqual(owner.claim, args.claim))
  if (
    remaining.some(
      (owner) =>
        owner.claim.worktreeScopeDigest !== args.claim.worktreeScopeDigest ||
        owner.surface.worktreeId !== args.surface.worktreeId ||
        owner.surface.tabId !== args.surface.tabId ||
        owner.surface.leafId !== args.surface.leafId
    )
  ) {
    throw new CodexSessionResumeOwnershipError({ kind: 'blocked', reason: 'unknown' })
  }
}
