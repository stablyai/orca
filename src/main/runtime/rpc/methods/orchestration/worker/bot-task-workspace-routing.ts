import type { z } from 'zod'
import type { WorkerTaskWorkspacePreviewParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { TaskWorkspacePlan } from '../../../../../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import { selectBotTaskReference } from '../../../../../bots/bot-task-workspace-reference'
import { resolveBotTaskWorkspace } from '../../../../../bots/bot-task-workspace-placement'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { findBotTaskWorkspaceDelivery } from '../../../../orchestration/db/worker-dispatch/bot-task-workspace-delivery'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { resolveWorkerLineage } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { RpcContext } from '../../../core'
import { BOT_ITEM_ORIGIN_PREFIX } from '../../bots-items-worker-origin'
import { itemsWriter } from '../../bots-items-caller'
import { resolveItem } from '../../bots-items-write-support'
import type { WorkerStartInput } from './start/worker-start-input'

type RoutingParams = z.infer<typeof WorkerTaskWorkspacePreviewParams>
type RoutingContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCaller' | 'orchestrationMutation' | 'recordMutationReceipt' | 'signal'
>
type RoutingTask = Awaited<ReturnType<typeof resolveRoutingTask>>

function refuse(message: string): never {
  throw new OrchestrationError('invalid_argument', message, { effectsApplied: false })
}

async function resolveRoutingTask(params: RoutingParams, ctx: RoutingContext) {
  const sessionId = sessionCallerOf(ctx.orchestrationCaller)?.sessionId
  const writer = itemsWriter(sessionId, { runtime: ctx.runtime, pairedDeviceId: undefined })
  if (writer.bot.routeWorkersByTaskWorkspace !== true) {
    refuse('Enable Route workers by task workspace in this bot’s settings to use task routing.')
  }
  const origin = params.origin
  if (origin !== undefined && !origin.startsWith(BOT_ITEM_ORIGIN_PREFIX)) {
    refuse('Select a Bot Item with --item.')
  }
  const store = ctx.runtime.botItems.store()
  const item = origin
    ? await resolveItem(store, origin.slice(BOT_ITEM_ORIGIN_PREFIX.length))
    : undefined
  if (item && (item.ownerBotId !== writer.bot.id || !isOpenBotItemStatus(item.status))) {
    refuse('Task routing requires an open Item owned by this bot.')
  }
  let reference
  try {
    reference = selectBotTaskReference(
      params.taskWorkspace.reference,
      item ? await store.links(item.uid) : []
    )
  } catch (error) {
    refuse(error instanceof Error ? error.message : String(error))
  }
  if (!reference && !item) {
    refuse('Provide the full task URL with --task-reference or select the bot’s Item with --item.')
  }
  // A URL-only call and an Item with that URL belong to the same task.
  const taskId = reference?.query ?? item?.uid
  return {
    reference,
    label: item ? `Item ${item.number} (${item.title})` : reference!.url,
    folderName: [reference?.label, item?.title].filter(Boolean).join(' '),
    lock: JSON.stringify(taskId),
    key: JSON.stringify([writer.bot.id, taskId, params.taskWorkspace.delivery]),
    origin: item && `${BOT_ITEM_ORIGIN_PREFIX}${item.uid}`
  }
}

async function resolvePlan(
  params: RoutingParams,
  ctx: RoutingContext,
  task: RoutingTask,
  db: OrchestrationDb
): Promise<TaskWorkspacePlan> {
  const delivery = findBotTaskWorkspaceDelivery(db, task.key)
  const previous = delivery?.placement
  let accepted: string | undefined
  if (delivery && previous) {
    const scope = previous.workspace.kind === 'folder' ? 'folder' : 'repo'
    if (scope !== params.taskWorkspace.scope) {
      refuse(
        'This delivery already uses another task scope. Select it or name a distinct delivery.'
      )
    }
    accepted =
      previous.workspace.kind === 'new-child'
        ? delivery.row.worktree_id
          ? `id:${delivery.row.worktree_id}`
          : undefined
        : previous.workspace.selector
  }
  const placement = await resolveBotTaskWorkspace(
    ctx.runtime,
    { ...params.taskWorkspace, worktree: params.worktree ?? accepted, repo: params.repo },
    task,
    previous
  )
  if (!delivery) {
    return { ...placement, action: 'start' }
  }
  if (
    accepted &&
    (placement.workspace.kind === 'new-child' || placement.workspace.selector !== accepted)
  ) {
    refuse(`This delivery already uses ${accepted}.`)
  }
  const latest = resolveWorkerLineage(db, delivery.row.dispatch_id)?.latest
  const continuation = latest && db.getWorkerDispatch(latest.id)
  const worker =
    continuation &&
    continuation.worktree_id === delivery.row.worktree_id &&
    (!task.origin || latest.origin_ref === task.origin)
      ? continuation
      : delivery.row
  return {
    ...placement,
    // A child may still be provisioning. Keep the accepted placement until its actual id is recorded.
    workspace:
      previous?.workspace.kind === 'new-child' && !delivery.row.worktree_id
        ? previous.workspace
        : placement.workspace,
    action: 'continue',
    dispatchId: worker.dispatch_id,
    state: worker.state
  }
}

export async function previewBotTaskWorkspace(params: RoutingParams, ctx: RoutingContext) {
  const task = await resolveRoutingTask(params, ctx)
  return resolvePlan(params, ctx, task, ctx.runtime.getOrchestrationDb())
}

const pending = new WeakMap<OrchestrationDb, Map<string, Promise<unknown>>>()

/** Recheck placement inside the task's queue so concurrent deliveries can reuse the same new child. */
export async function dispatchBotTaskWorkspace(
  params: WorkerStartInput,
  ctx: RoutingContext,
  start: (input: WorkerStartInput) => Promise<unknown>
): Promise<unknown> {
  if (!params.taskWorkspace) {
    return start(params)
  }
  if (params.on || params.terminal || params.task || params.retryOf || params.crossStoreParent) {
    refuse(
      'Task routing takes a new brief from a bot’s chat. Use the existing dispatch for follow-ups or recovery.'
    )
  }
  const routing = { ...params, taskWorkspace: params.taskWorkspace }
  const task = await resolveRoutingTask(routing, ctx)
  const db = ctx.runtime.getOrchestrationDb()
  const queues = pending.get(db) ?? new Map<string, Promise<unknown>>()
  pending.set(db, queues)
  const execute = async () => {
    ctx.signal?.throwIfAborted()
    const plan = await resolvePlan(routing, ctx, task, db)
    if (plan.action === 'continue') {
      const result = { dispatchId: plan.dispatchId, taskWorkspacePlan: plan }
      // An existing delivery never inserts a Dispatch, so checkpoint its request here.
      if (ctx.orchestrationMutation) {
        db.beginMutationReceipt(ctx.orchestrationMutation)
        ctx.recordMutationReceipt?.(result)
      }
      return result
    }
    const { workspace } = plan
    const create = workspace.kind === 'new-child'
    const started = await start({
      ...params,
      origin: task.origin,
      worktree: create ? 'new-child' : workspace.selector,
      repo: create ? `id:${workspace.repoId}` : undefined,
      ...(create
        ? {
            taskParentFolder: workspace.parent,
            taskWorkspaceReference: task.reference?.attachment
          }
        : {}),
      taskWorkspaceDelivery: { key: task.key, placement: plan }
    })
    return { ...(started && typeof started === 'object' ? started : {}), taskWorkspacePlan: plan }
  }
  const operation = (queues.get(task.lock) ?? Promise.resolve()).then(execute, execute)
  queues.set(task.lock, operation)
  try {
    return await operation
  } finally {
    if (queues.get(task.lock) === operation) {
      queues.delete(task.lock)
    }
  }
}
