import { hostMayUseGatewayNow } from '../../worker-accounts/worker-account-trust'
import { gitScopeFromCheckout } from '../../../../credential-gateway/credential-gateway-git-scope'
import type { CredentialGatewayGitScope } from '../../../../credential-gateway/credential-gateway-launch-tokens'

/** The coordinator's own checkout of the project a host's repository belongs to; null leaves the
 *  launch without git. Installed by the host registry (host repo -> project -> local checkout). */
type GatewayGitCheckout = (environmentId: string, repoSelector: string) => Promise<string | null>

let gitCheckoutFor: GatewayGitCheckout = async () => null

export function installGatewayGitCheckout(lookup: GatewayGitCheckout | null): void {
  gitCheckoutFor = lookup ?? (async () => null)
}

export function gatewayGitCheckoutFor(
  environmentId: string,
  repoSelector: string
): Promise<string | null> {
  return gitCheckoutFor(environmentId, repoSelector)
}

/** The work placed on a host or being restored to it (placement's hostGitWork): the pairing, and
 *  per start its host repository selector or, for a new child, its caller's workspace id here.
 *  Null when the host has none. */
export type GatewayHostWork = {
  peerFingerprint: string
  work: readonly { hostRepo: string | null; callerWorktree: string | null }[]
}
type GatewayHostDispatches = (environmentId: string) => Promise<GatewayHostWork | null>

let hostDispatches: GatewayHostDispatches = async () => null

export function installGatewayHostDispatches(lookup: GatewayHostDispatches | null): void {
  hostDispatches = lookup ?? (async () => null)
}

/** Read-only scope of one of the coordinator's checkouts: what a job may fetch. */
export async function gatewayReadScopeOfCheckout(
  checkout: string
): Promise<CredentialGatewayGitScope | null> {
  const scope = await gitScopeFromCheckout(checkout)
  return scope && scope.read.length > 0
    ? { read: scope.read, push: null, protectedBranches: [] }
    : null
}

/**
 * What a host's own Orca may fetch on its client certificate alone (worktree provisioning, move
 * restore): the repositories of the Dispatches placed on it or being restored to it, worked out
 * from the coordinator's checkouts on every request. Empty when the host may not gateway now.
 */
export async function hostGitReadScope(environmentId: string): Promise<readonly string[]> {
  const placed = await hostDispatches(environmentId)
  if (!placed || !hostMayUseGatewayNow(environmentId, placed.peerFingerprint)) {
    return []
  }
  const read = new Set<string>()
  for (const { hostRepo, callerWorktree } of placed.work) {
    // A workspace id is `<repoId>::<path>`; the scope reads that repository's main checkout.
    const checkout = hostRepo
      ? await gitCheckoutFor(environmentId, hostRepo)
      : (callerWorktree?.split('::')[1] ?? null)
    for (const entry of checkout ? ((await gitScopeFromCheckout(checkout))?.read ?? []) : []) {
      read.add(entry)
    }
  }
  return [...read]
}
