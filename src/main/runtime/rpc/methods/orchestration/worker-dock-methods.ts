import {
  WorkerDockSubscribe,
  WorkerDockRead,
  WorkerDockAcknowledge,
  WorkerDockResultRead,
  WorkerDockStop
} from '#shared/orchestration/dock/worker-dock'
import {
  defineOrchestrationMethod,
  defineOrchestrationStreamingMethod
} from './access/orchestration-method-access'
import {
  readWorkerDock,
  acknowledgeWorkerDock,
  readWorkerDockResult,
  workerDockSession
} from '../../../orchestration/dock/worker-dock-read'
import {
  refreshWorkerDockActivity,
  workerDockActivitySource
} from '../../../orchestration/dock/worker-dock-activity'
import {
  refreshWorkerDockElsewhereActivity,
  releaseWorkerDockElsewhereActivity,
  workerDockElsewhereActivitySource
} from '../../../orchestration/dock/worker-dock-elsewhere-activity'
import { subscribeWorkerDock } from '../../../orchestration/dock/worker-dock-stream'
import { stopWorkerAndHelpers } from './worker/worker-stop'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { isPersonCaller } from './access/worker-approval-access'
import { isRemoteOwnedDispatch } from '../../../orchestration/db/remote-owned/remote-dispatch-records'
import type { RpcContext } from '../../core'
import type { WorkerDockSnapshot } from '#shared/orchestration/dock/worker-dock'
import {
  botShareScopeOf,
  botShareSeesChat,
  readsAllChats
} from '../../../../bots/team-share/bot-share-chats'
import { MEMBER_SCOPED } from '../../callers/rpc-method-callers'

/** Clear and Stop are the person's: this computer's Orca window, or a paired window or phone that
 *  says it is one. The orca CLI, agents and a paired Orca's forwarded calls are refused. */
function requireOwner({ ctx }: { ctx: RpcContext }): void {
  if (!isPersonCaller(ctx)) {
    throw new OrchestrationError(
      'owner_required',
      'Use Orca to clear or stop workers in this dock.'
    )
  }
}

/** As the host sends it: a Member's names no chat they can't open. */
function snapshotFor(context: RpcContext, snapshot: WorkerDockSnapshot): WorkerDockSnapshot {
  const scope = botShareScopeOf(context)
  const elsewhere =
    scope && !readsAllChats(scope)
      ? snapshot.elsewhere?.filter((row) => botShareSeesChat(context.runtime, scope, row.sessionId))
      : snapshot.elsewhere
  return { ...snapshot, ...(elsewhere ? { elsewhere } : {}), hostNow: Date.now() }
}

let sequence = 0
export const ORCHESTRATION_WORKER_DOCK_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.workerDockRead',
    permission: 'workspace',
    share: 'not-shared',
    // Read-only: the chat's worker strip. Stop and Clear stay on the desktop (the host refuses a phone).
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    access: { kind: 'localOnly', targets: { party: 'party' } },
    params: WorkerDockRead,
    handler: (request, context) => {
      const { runtime } = context
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const source = workerDockSession(request.party)
      if (request.seed && !db.workerDockSources.needsSeed(source)) {
        return { revision: 0, expired: false, identities: [], rows: [], anchor: null }
      }
      if (!request.seed) {
        refreshWorkerDockActivity(db, request.party, runtime)
      }
      // Other chats' counted ready workers are refreshed on every read, seeds included; the copy
      // is kept only while an open island of this chat watches them.
      try {
        const snapshot = readWorkerDock(db, request, {
          refreshElsewhere: (ready) => {
            refreshWorkerDockElsewhereActivity(db, source, ready, runtime)
          }
        })
        return snapshotFor(context, snapshot)
      } finally {
        releaseWorkerDockElsewhereActivity(db, source)
      }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerDockAcknowledge',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    access: { kind: 'localOnly', targets: { party: 'party' }, rule: requireOwner },
    params: WorkerDockAcknowledge,
    handler: (request, { runtime }) => {
      acknowledgeWorkerDock(runtime.parts.orchestration.getOrchestrationDb(), request)
      return { acknowledged: request.acknowledged }
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerDockResult',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: MEMBER_SCOPED },
    access: { kind: 'localOnly', targets: { party: 'party', dispatch: 'dispatch' } },
    params: WorkerDockResultRead,
    handler: ({ party, dispatch }, { runtime }) =>
      readWorkerDockResult(runtime.parts.orchestration.getOrchestrationDb(), party, dispatch)
  }),
  defineOrchestrationMethod({
    name: 'orchestration.workerDockStop',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    access: {
      kind: 'localOnly',
      targets: { party: 'party', dispatch: 'dispatch' },
      rule: requireOwner
    },
    params: WorkerDockStop,
    handler: async ({ party, dispatch }, { runtime, orchestrationMutation }) => {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      const source = workerDockSession(party)
      if (
        db.federatedDispatches.getFederatedDispatch(dispatch) ||
        isRemoteOwnedDispatch(db, dispatch)
      ) {
        throw new OrchestrationError(
          'remote_owner_actions_unsupported',
          'Stop or clear this from the computer it runs on.'
        )
      }
      const fact = db.db
        .prepare('SELECT source FROM worker_dock_facts WHERE dispatch_id = ?')
        .get(dispatch)
      if (!fact || fact.source !== source) {
        throw new OrchestrationError(
          'dispatch_not_found',
          'This worker is not part of this source session.'
        )
      }
      // The worker-stop owner: a repeat joins the stop in flight or finds the worker settled.
      return stopWorkerAndHelpers(runtime, dispatch, orchestrationMutation)
    }
  }),
  defineOrchestrationStreamingMethod({
    name: 'orchestration.workerDockSubscribe',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    access: { kind: 'localOnly', targets: { party: 'party' } },
    params: WorkerDockSubscribe,
    handler: ({ party, includeRows, currentOnly }, context, emit) =>
      new Promise<void>((resolve) => {
        const { runtime, signal, connectionId, requestId } = context
        if (signal?.aborted) {
          resolve()
          return
        }
        const key = `worker-dock:${connectionId ?? 'local'}:${++sequence}`
        const close = () => runtime.parts.events.subscriptions.cleanup(key)
        const db = runtime.parts.orchestration.getOrchestrationDb()
        const stop = subscribeWorkerDock(
          db,
          party,
          (snapshot) => emit(snapshotFor(context, snapshot)),
          workerDockActivitySource(db, party, runtime),
          includeRows !== false,
          currentOnly,
          workerDockElsewhereActivitySource(db, workerDockSession(party), runtime)
        )
        runtime.parts.events.subscriptions.register(
          key,
          () => {
            stop()
            signal?.removeEventListener('abort', close)
            // A relay holds a stream's id until its end frame, as crew streams send.
            emit({ type: 'end' })
            resolve()
          },
          connectionId,
          // A phone ends this one stream by its request id (`orchestration.workerApprovalsUnsubscribe`).
          requestId
        )
        signal?.addEventListener('abort', close, { once: true })
        if (signal?.aborted) {
          close()
        }
      })
  })
]
