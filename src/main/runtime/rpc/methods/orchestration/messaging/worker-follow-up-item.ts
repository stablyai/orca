import { dispatchItemUid } from '../../../../../bots/items/bot-item-dispatch-facts'
import type { BotItemsRemote } from '../../../../../bots/items/bot-items-ops'
import { callerBotId, findItem, resolveItem } from '../../bots/items/write-support'
import { resolveWorkerLineage } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { parseWorkerTerminalPriorOwnerIds } from '../../../../orchestration/db/pane-key-match'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { WorkerTerminalResourceRow } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { workerStartOptionsAgent } from '../../../../orchestration/workers/launch/worker-launch-observation'
import { parseStartOptions } from '../worker/follow-up/worker-earlier-work'
import { replacementWorkerCommand } from '../worker/start/replacement-worker-command'
import type { FollowUpContext, WorkerFollowUpPlan } from './worker-follow-up'

/** `send --to dispatch:<id> --item <n>`: new work for that item, which only a follow-up can take, so
 *  the item leaves the mail's params; item mail's `--file` never goes with it. */
export function splitForItem<P extends { item?: string; files?: string[] }>(
  to: string,
  params: P
): { forItem: string | undefined; params: P } {
  const forItem = to.startsWith('dispatch:') ? params.item : undefined
  if (forItem === undefined) {
    return { forItem, params }
  }
  if (params.files?.length) {
    throw new OrchestrationError(
      'invalid_argument',
      "--file goes with --to bot:<name> --item <n>. A worker's new work names its files in --body. Nothing was sent.",
      { effectsApplied: false }
    )
  }
  return { forItem, params: { ...params, item: undefined } }
}

/** `send --to dispatch: --item`: only a finished worker's follow-up takes work for an item, unless
 *  a working worker is already on that item; otherwise its report would answer for both. */
export function assertFollowUpForItem(
  forItem: string | undefined,
  followsUp: boolean,
  running = false
): void {
  if (forItem !== undefined && !followsUp) {
    const steerHint = running ? ' Omit --item to message this running worker now.' : ''
    throw new OrchestrationError(
      'invalid_argument',
      `--item gives a finished worker on this computer a follow-up for that item, and this one can't take one now: it is still working, runs on another computer, or another send just gave it work. Wait for its report, or start a new one without --terminal, with \`orchestration worker-start --item <n>\`.${steerHint} Nothing was sent.`,
      { effectsApplied: false }
    )
  }
}

async function inspectWorkerLineageForItem(
  store: BotItemsRemote,
  db: OrchestrationDb,
  starts: readonly string[],
  resource: Pick<WorkerTerminalResourceRow, 'prior_owner_dispatch_ids'> | undefined,
  itemUid: string
): Promise<{ matched: boolean; elsewhere: boolean; unchecked: boolean }> {
  // Walk every step in this worker's lineage (addressed, latest, and earlier terminal owners);
  // cycle-safe via `steps` so long-lived single-item workers never hit an arbitrary step ceiling.
  const steps = new Set<string>()
  let matched = false
  let elsewhere = false
  const walk = (start: string): void => {
    let id: string | null = start
    for (; id && !steps.has(id) && !elsewhere;) {
      steps.add(id)
      const uid = dispatchItemUid(db, id)
      if (uid === itemUid) {
        matched = true
      } else if (uid !== null) {
        elsewhere = true
      }
      id = db.dispatches.getDispatchContextById(id)?.follow_up_of_dispatch_id ?? null
    }
  }
  for (const start of starts) {
    walk(start)
  }
  const savedOwners = resource?.prior_owner_dispatch_ids ?? '[]'
  const owners = elsewhere ? [] : parseWorkerTerminalPriorOwnerIds(savedOwners)
  // An unreadable list, as the terminal's release treats it, can't be checked.
  const unchecked = owners === null
  if (owners) {
    for (const owner of owners) {
      walk(owner)
      if (elsewhere) {
        break
      }
    }
  }
  if (elsewhere || unchecked) {
    return { matched, elsewhere, unchecked }
  }
  const allSteps = [...steps]
  for (let offset = 0; offset < allSteps.length && !elsewhere; offset += 500) {
    const chunk = allSteps.slice(offset, offset + 500)
    const linked = await store.itemsLinking('dispatch', chunk, 2)
    if (linked.some((uid) => uid !== itemUid)) {
      elsewhere = true
    } else if (linked.includes(itemUid)) {
      matched = true
    }
  }
  return { matched, elsewhere, unchecked }
}

/** Pre-step before follow-up planning: whether a still-working local worker is already linked
 *  exclusively to `forItem`, so it takes the mail in place. The worker may report during these reads,
 *  so the caller keeps `forItem` for the follow-up it may then need. */
export async function workingWorkerIsOnItem(args: {
  ctx: FollowUpContext
  db: OrchestrationDb
  addressedDispatchId: string
  forItem: string
  planFollowUp: (dispatchId: string) => WorkerFollowUpPlan | undefined
}): Promise<boolean> {
  const { ctx, db, addressedDispatchId, forItem, planFollowUp } = args
  const plan = planFollowUp(addressedDispatchId)
  if (plan?.kind === 'start') {
    return false
  }
  const targetId = plan?.dispatchId ?? addressedDispatchId
  const target = db.dispatches.getDispatchContextById(targetId)
  if (
    !target ||
    (target.status !== 'pending' && target.status !== 'dispatched') ||
    db.federatedDispatches.getFederatedDispatch(targetId)
  ) {
    return false
  }
  const store = await ctx.runtime.parts.bots.botItems.existingStore(false)
  const item = store ? await findItem(store, forItem, callerBotId(ctx)) : null
  if (store && item) {
    const lineage = resolveWorkerLineage(db, targetId)
    const starts = lineage
      ? [addressedDispatchId, targetId, lineage.latest.id]
      : [addressedDispatchId, targetId]
    const { matched, elsewhere, unchecked } = await inspectWorkerLineageForItem(
      store,
      db,
      starts,
      lineage?.resource,
      item.uid
    )
    if (matched && !elsewhere && !unchecked) {
      return true
    }
  }
  assertFollowUpForItem(forItem, false, true)
  return false
}

/** A worker on one item, by its start or a link to any of its steps, never takes another's: its
 *  lineage would then speak for both items. */
export async function assertSameItem(
  ctx: FollowUpContext,
  db: OrchestrationDb,
  plan: Extract<WorkerFollowUpPlan, { kind: 'start' }>,
  forItem: string
): Promise<void> {
  const store = ctx.runtime.parts.bots.botItems.store()
  const item = await resolveItem(store, forItem, callerBotId(ctx))
  const { elsewhere, unchecked } = await inspectWorkerLineageForItem(
    store,
    db,
    [plan.addressed, plan.latest.id],
    plan.resource,
    item.uid
  )
  if (!elsewhere && !unchecked) {
    return
  }
  const worker = db.workerDispatches.getWorkerDispatch(
    plan.resource?.origin_dispatch_id ?? plan.latest.id
  )
  const command = replacementWorkerCommand({
    item: item.number,
    workspaceId: plan.resource?.worktree_id ?? worker?.worktree_id,
    agent:
      worker &&
      (parseStartOptions(worker.start_options).agent ??
        workerStartOptionsAgent(worker.start_options))
  })
  const reason = elsewhere
    ? `This worker has worked for another item, so it can't take work for item ${item.number}.`
    : `This worker's history is too long to check that it worked only for item ${item.number}.`
  throw new OrchestrationError(
    'invalid_argument',
    `${reason} Start a new worker for it, without --terminal: \`${command}\`. Nothing was sent.`,
    { effectsApplied: false }
  )
}
