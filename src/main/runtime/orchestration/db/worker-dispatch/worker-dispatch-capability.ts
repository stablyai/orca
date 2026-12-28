import { createHash, randomBytes } from 'node:crypto'
import {
  DISPATCH_CAPABILITY_ENV,
  DISPATCH_CAPABILITY_PREFIX
} from '#shared/orchestration/dispatch-capability'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { DispatchContextRow } from '../orchestration-records'
import { OrchestrationStore } from '../orchestration-store'

// Not every CLI: OpenCode tabs can share one server, whose commands would all get the first tab's credential.
const HOLDERS: ReadonlySet<TuiAgent> = new Set(['claude', 'claude-agent-teams', 'codex'])

const hashDispatchCapability = (capability: string): string =>
  createHash('sha256').update(capability).digest('hex')

/** A new terminal's own credential: only its environment holds it. Orca keeps the hash, which DISPATCH_CONTEXT_COLUMN_LIST leaves out so that no Dispatch row shows it. */
export function newDispatchCapability(agent: TuiAgent): {
  env: Record<string, string>
  hash: string | null
} {
  if (!HOLDERS.has(agent)) {
    return { env: {}, hash: null }
  }
  const capability = `${DISPATCH_CAPABILITY_PREFIX}${randomBytes(32).toString('base64url')}`
  return {
    env: { [DISPATCH_CAPABILITY_ENV]: capability },
    hash: hashDispatchCapability(capability)
  }
}

export class DispatchCredentialStore extends OrchestrationStore {
  mintDispatchCapability(dispatchId: string, agent: TuiAgent): Record<string, string> {
    const { env, hash } = newDispatchCapability(agent)
    const status = this.orchestration.dispatches.getDispatchContextById(dispatchId)?.status
    if (hash && status) {
      this.orchestration.lifecycle.transitionLifecycle({
        entity: 'dispatch',
        id: dispatchId,
        from: status,
        to: status,
        projection: { worker_credential_hash: hash }
      })
    }
    return env
  }

  /** Newest first: the Dispatches its process ran, and the closed ones they continue, for a retry's receipt. */
  getDispatchesByCapability(capability: string): DispatchContextRow[] {
    const { dispatches, dispatchLookup } = this.orchestration
    const held = new Map<string, DispatchContextRow>()
    let row = dispatchLookup.getLatestDispatchForCredential(hashDispatchCapability(capability))
    while (row && !held.has(row.id)) {
      held.set(row.id, row)
      row = row.follow_up_of_dispatch_id
        ? dispatches.getDispatchContextById(row.follow_up_of_dispatch_id)
        : undefined
    }
    return [...held.values()]
  }
}
