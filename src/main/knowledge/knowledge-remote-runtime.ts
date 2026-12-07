import { knowledgeAuthorityWatch } from './knowledge-authority-watch'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { isHostShuttingDown } from '../startup/quit/host-shutdown-state'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { notifyPeerMailQueued } from '../runtime/orchestration/federation/peer-mail/peer-mail-waiters'
import { KnowledgeRemoteCalls } from './knowledge-remote-calls'

const brokers = new WeakMap<
  OrcaRuntimeService,
  { db: OrchestrationDb; calls: KnowledgeRemoteCalls }
>()
const active = new Set<KnowledgeRemoteCalls>()
let shutdownAttached = false

export function knowledgeRemoteCalls(runtime: OrcaRuntimeService): KnowledgeRemoteCalls {
  if (isHostShuttingDown()) {
    throw new Error('Remote Knowledge is unavailable while Orca shuts down')
  }
  if (!shutdownAttached) {
    getAppEnvironment().onWillQuit(disposeKnowledgeRemoteCalls)
    shutdownAttached = true
  }
  const db = runtime.getOrchestrationDb()
  const existing = brokers.get(runtime)
  if (existing?.db === db) {
    return existing.calls
  }
  if (existing) {
    existing.calls.dispose()
    active.delete(existing.calls)
  }
  const calls = new KnowledgeRemoteCalls(
    () => notifyPeerMailQueued(db.db),
    (context, revoke) =>
      knowledgeAuthorityWatch(runtime, context, {
        dispatches: [context.dispatchId, context.rootDispatchId],
        remote: true
      })(revoke)
  )
  active.add(calls)
  brokers.set(runtime, { db, calls })
  return calls
}

export function disposeKnowledgeRemoteCalls(): void {
  for (const calls of active) {
    calls.dispose()
  }
  active.clear()
}
