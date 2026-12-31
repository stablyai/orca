import type {
  WorkerFollowUpReceipt,
  WorkerStartReceipt
} from '#shared/orchestration/workers/orchestration-worker-start-result'
import {
  planSemanticWorkerFollowUp,
  workerFollowUpArguments
} from '../worker/follow-up/worker-follow-up-admission'
/** A message to a worker that finished becomes its next Task: worker-start run for the sender, on that same worker.
 *  Open workers take it in place, closed ones reopen in their saved conversation, and agents that keep none start fresh. */

import { BOT_ITEM_ORIGIN_PREFIX } from '../../bots/items/worker-origin'
import { callerMailProvenance } from '../../../../orchestration/db/messages/message-orca-provenance'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  carryWorkerResumeSession,
  resolveWorkerLineage
} from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { UNVERIFIED_FOLLOW_UP_LINE } from '#shared/orchestration/mailbox/sender-verification'
import type {
  DispatchContextRow,
  MessageType
} from '../../../../orchestration/db/orchestration-records'
import {
  workerKeepOpenReason,
  type WorkerTerminalResourceRow
} from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { RpcContext } from '../../../core'
import { startWorker } from '../worker/worker-start-method'
import {
  chooseWorkerFollowUpPlacement,
  type WorkerFollowUpDelivery
} from '../worker/follow-up/worker-follow-up-choice'
import { assertSameItem } from './worker-follow-up-item'

export { assertFollowUpForItem, splitForItem, workingWorkerIsOnItem } from './worker-follow-up-item'

export type WorkerFollowUpPlan =
  | { kind: 'steer'; dispatchId: string }
  | {
      kind: 'start'
      addressed: string
      latest: DispatchContextRow
      resource: WorkerTerminalResourceRow | undefined
    }

export type WorkerFollowUpOutcome =
  | { kind: 'steer'; dispatchId: string }
  | { kind: 'started'; receipt: WorkerFollowUpReceipt }

export type FollowUpContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCompatibilityEvidence' | 'orchestrationCaller' | 'orchestrationMutation'
>

/** Synchronous, so a send to a working worker is admitted as mail before anything can settle it.
 *  Undefined: the mail path decides (a working worker, lifecycle types, paired servers, no worker-start). */
export function planWorkerFollowUp(
  db: OrchestrationDb,
  dispatchId: string,
  params: { type?: MessageType; interrupt?: boolean } | MessageType = 'status'
): WorkerFollowUpPlan | undefined {
  const type = typeof params === 'string' ? params : (params.type ?? 'status')
  return planSemanticWorkerFollowUp(
    dispatchId,
    db.dispatches.getDispatchContextById(dispatchId),
    () => resolveWorkerLineage(db, dispatchId),
    type,
    (id) => Boolean(db.federatedDispatches.getFederatedDispatch(id)),
    (id) => Boolean(db.workerDispatches.getWorkerDispatch(id))
  )
}

export async function startWorkerFollowUp(args: {
  ctx: FollowUpContext
  db: OrchestrationDb
  plan: Extract<WorkerFollowUpPlan, { kind: 'start' }>
  from: string
  message: { subject: string; body?: string | undefined; payload?: string }
  /** `message` is a caller's mail whose sender Orca did not work out. */
  senderUnverified?: boolean
  /** The Dispatch whose unread mail this follow-up's Task tells it to check. */
  takesMailOf?: string
  /** The Dispatch whose answered question starts this follow-up, checked again in the claim. */
  answersDispatch?: string
  /** `send --item <n>`: the follow-up is for that item, kept on its Dispatch as `worker-start --item`. */
  forItem?: string
  /** `send --for <message id>`: the question this follow-up is started to answer. */
  forQuestion?: string
}): Promise<WorkerFollowUpOutcome> {
  const { ctx, db } = args
  const { latest, resource } = args.plan
  if (args.forItem !== undefined) {
    await assertSameItem(ctx, db, args.plan, args.forItem)
  }
  const { subject, body, payload } = args.message
  const spec = body || subject
  const cleanPayload = payload && callerMailProvenance({ from: args.from, payload })
  const task = cleanPayload ? `${spec}\n[Payload: ${cleanPayload}]` : spec
  let delivery: WorkerFollowUpDelivery = 'follow_up'
  let reopening = false
  let freshInstead = false
  let releasedShellOf: string | undefined
  let receipt: WorkerStartReceipt
  try {
    receipt = await startWorker(
      {
        from: args.from,
        run: latest.run_id,
        spec: args.senderUnverified ? `${UNVERIFIED_FOLLOW_UP_LINE}\n\n${task}` : task,
        taskTitle: subject,
        ...(args.forItem !== undefined
          ? { origin: `${BOT_ITEM_ORIGIN_PREFIX}${args.forItem}` }
          : {}),
        ...(args.forQuestion !== undefined ? { forQuestion: args.forQuestion } : {})
      },
      // The send's own receipt is already pending; the follow-up only names what it accepted.
      { ...ctx, orchestrationMutation: undefined },
      {
        ...workerFollowUpArguments(args.plan),
        place: async (assertCreatorCurrent) => {
          const placement = await chooseWorkerFollowUpPlacement(ctx.runtime, db, latest, resource, {
            admit: assertCreatorCurrent,
            requested: (dispatchId) => {
              releasedShellOf = dispatchId
            }
          })
          delivery = placement.delivery
          const { reopen } = placement
          reopening = Boolean(reopen)
          return {
            ...placement,
            ...(reopen
              ? {
                  reopen: async (dispatchId, launchPreferences) => {
                    const reopened = await reopen(dispatchId, launchPreferences)
                    freshInstead = reopened === null
                    return reopened
                  }
                }
              : {})
          }
        },
        ...(ctx.orchestrationMutation ? { acceptedBy: ctx.orchestrationMutation } : {}),
        ...(args.takesMailOf ? { takesMailOf: args.takesMailOf } : {}),
        ...(args.answersDispatch ? { answersDispatch: args.answersDispatch } : {})
      }
    )
  } catch (error) {
    // A racing send claimed this worker first; this message steers that follow-up.
    if (error instanceof OrchestrationError && error.code === 'follow_up_claimed') {
      return { kind: 'steer', dispatchId: readClaimedDispatchId(error) ?? latest.id }
    }
    throw releasedShellOf ? afterShellRelease(error, releasedShellOf) : error
  }
  const started: WorkerFollowUpReceipt = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: startWorker always answers a receipt.
    ...(receipt && typeof receipt === 'object' ? receipt : ({} as WorkerStartReceipt)),
    delivery: freshInstead ? 'started_fresh' : delivery,
    followUpOf: latest.id
  }
  if (
    resource &&
    'dispatchId' in started &&
    typeof started.dispatchId === 'string' &&
    reopening &&
    !freshInstead
  ) {
    carryWorkerResumeSession(db, started.dispatchId, resource)
    // Keep open belongs to the conversation, not its closed terminal. Read the snapshot taken before
    // placement, because closing the leftover shell clears it on the live row.
    const keptOpen = workerKeepOpenReason(resource)
    if (keptOpen) {
      db.terminalArchives.retainWorkerTerminalResource(started.dispatchId, keptOpen)
    }
  }
  return { kind: 'started', receipt: started }
}

/** Closing the leftover shell was requested before this refusal and stays requested, so the refusal keeps its cause but not its claim that nothing happened. */
function afterShellRelease(error: unknown, dispatchId: string): unknown {
  if (!(error instanceof OrchestrationError)) {
    return error
  }
  const { data } = error
  if (
    typeof data !== 'object' ||
    data === null ||
    !('effectsApplied' in data) ||
    data.effectsApplied !== false
  ) {
    return error
  }
  // Refusals that claim no effects end with a "No ... effects were applied." sentence; that sentence is what goes.
  return new OrchestrationError(
    error.code,
    `${error.message.replace(/\s*No [^.]*effects were applied\.$/, '')} The follow-up did not start, but Orca had already asked to close the shell Dispatch ${dispatchId}'s finished agent left behind.`,
    { ...data, effectsApplied: true }
  )
}

function readClaimedDispatchId(error: OrchestrationError): string | undefined {
  const data = error.data
  const id =
    typeof data === 'object' && data !== null && 'followUpDispatchId' in data
      ? data.followUpDispatchId
      : undefined
  return typeof id === 'string' ? id : undefined
}
