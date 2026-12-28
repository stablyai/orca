import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RpcContext } from '../../rpc/core'
import { OrchestrationError } from '../orchestration-error'
import { isPersonCaller } from '../../rpc/methods/orchestration/access/worker-approval-access'
import {
  linkHostRepo,
  listHostRepoLinks,
  unlinkHostRepo,
  type HostRepoLink
} from '../db/hosts/host-repo-store'
import type {
  HostRepoLinkListParams,
  HostRepoLinkParams
} from '#shared/rpc-contract/orchestration/orchestration-host-registry-params'

type LinkParams = ReturnType<typeof HostRepoLinkParams.parse>
type ListParams = ReturnType<typeof HostRepoLinkListParams.parse>

/** One of this coordinator's repos by ID, path or exact name; its checkout path. */
function coordinatorCheckout(runtime: OrcaRuntimeService, selector: string): string {
  const repos = runtime.parts.host.requireStore().getRepos()
  const matches = repos.filter(
    (repo) => repo.id === selector || repo.path === selector || repo.displayName === selector
  )
  if (matches.length !== 1) {
    throw new OrchestrationError(
      'invalid_argument',
      matches.length === 0
        ? `No repository ${selector} on this Orca.`
        : `${selector} names more than one repository here; use its ID or path.`
    )
  }
  return matches[0]!.path
}

/**
 * Says which of this coordinator's checkouts a host's repository is: the credential gateway serves git for work
 * there only from that checkout's remotes, and pushes only to its push remote. Without a link the
 * work has no git through the credential gateway.
 */
export async function setHostRepoLink(
  runtime: OrcaRuntimeService,
  params: LinkParams,
  ctx: Pick<RpcContext, 'caller' | 'orchestrationCaller' | 'clientKind' | 'clientCapabilities'>
): Promise<{ links: HostRepoLink[] }> {
  // A link widens what work on a host may fetch and push, like a trust raise: a person adds it;
  // anyone here may remove one.
  if (!params.remove && !isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'forbidden',
      'Repo links are added by a person in the Orca app or on a paired phone, not from the CLI or an agent. No effects were applied.',
      { effectsApplied: false }
    )
  }
  const server = await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.host)
  const db = runtime.parts.orchestration.getOrchestrationDb()
  if (params.remove) {
    unlinkHostRepo(db, server.environmentId, params.hostRepo)
  } else {
    if (!params.repo) {
      throw new OrchestrationError('invalid_argument', '--repo names this Orca’s checkout to link.')
    }
    linkHostRepo(
      db,
      server.environmentId,
      params.hostRepo,
      coordinatorCheckout(runtime, params.repo)
    )
  }
  return { links: listHostRepoLinks(db, server.environmentId) }
}

export async function listRepoLinks(
  runtime: OrcaRuntimeService,
  params: ListParams
): Promise<{ links: HostRepoLink[] }> {
  const environmentId = params.host
    ? (await runtime.parts.orchestration.resolveOrchestrationWorkerServer(params.host))
        .environmentId
    : undefined
  return {
    links: listHostRepoLinks(runtime.parts.orchestration.getOrchestrationDb(), environmentId)
  }
}
