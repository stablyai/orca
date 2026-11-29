import type { z } from 'zod'
import type { WorkerTaskWorkspacePreviewParams } from '../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import type { TaskWorkspacePlan } from '../../../../../../shared/rpc-contract/orchestration/task-workspace-routing-params'
import { isOpenBotItemStatus } from '../../../../../../shared/bots/bot-items'
import { getRepoExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { folderIdOfSelector } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  itemLinksBotTaskReference,
  selectBotTaskReference
} from '../../../../../bots/bot-task-workspace-reference'
import { resolveBotTaskWorkspace } from '../../../../../bots/bot-task-workspace-placement'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { sessionCallerOf } from '../../../../orchestration/addressing/orchestration-caller-identity'
import { findBotTaskWorkspaceDelivery } from '../../../../orchestration/db/worker-dispatch/bot-task-workspace-delivery'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { resolveWorkerLineage } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { hostQualifiedRepoSelector } from '../../../../workspaces/catalog/runtime-repo-selector'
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
  const origin = params.origin
  if (origin !== undefined && !origin.startsWith(BOT_ITEM_ORIGIN_PREFIX)) {
    refuse('Select a Bot Item with --item.')
  }
  const store = ctx.runtime.botItems.store()
  const item = origin
    ? await resolveItem(store, origin.slice(BOT_ITEM_ORIGIN_PREFIX.length))
    : undefined
  if (item && item.ownerBotId !== writer.bot.id) {
    refuse('Task routing requires an Item owned by this bot.')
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
    botId: writer.bot.id,
    reference,
    label: item ? `Item ${item.number} (${item.title})` : reference!.url,
    folderName: [reference?.label, item?.title].filter(Boolean).join(' '),
    lock: JSON.stringify(taskId),
    key: JSON.stringify([writer.bot.id, taskId, params.taskWorkspace.delivery]),
    enabled: writer.bot.routeWorkersByTaskWorkspace === true,
    open: !item || isOpenBotItemStatus(item.status),
    origin: item && `${BOT_ITEM_ORIGIN_PREFIX}${item.uid}`
  }
}

async function matchesDeliveryOrigin(
  runtime: RoutingContext['runtime'],
  task: RoutingTask,
  originalOrigin: string | null | undefined,
  followUpOrigin: string | null
): Promise<boolean> {
  if (followUpOrigin === originalOrigin) {
    return true
  }
  // A URL-only delivery may acquire an Item on a follow-up.
  if (
    originalOrigin !== null ||
    !task.reference ||
    !followUpOrigin?.startsWith(BOT_ITEM_ORIGIN_PREFIX)
  ) {
    return false
  }
  const store = runtime.botItems.store()
  const item = await store.get(followUpOrigin.slice(BOT_ITEM_ORIGIN_PREFIX.length))
  return (
    item?.ownerBotId === task.botId &&
    itemLinksBotTaskReference(await store.links(item.uid), task.reference)
  )
}

async function resolvePlan(
  params: RoutingParams,
  ctx: RoutingContext,
  task: RoutingTask,
  db: OrchestrationDb
): Promise<TaskWorkspacePlan> {
  const delivery = findBotTaskWorkspaceDelivery(db, task.key)
  if (!delivery) {
    if (!task.enabled) {
      refuse('Enable Route workers by task workspace in this bot’s settings to use task routing.')
    }
    if (!task.open) {
      refuse('The Item must be open to dispatch new work.')
    }
    const placement = await resolveBotTaskWorkspace(
      ctx.runtime,
      { ...params.taskWorkspace, worktree: params.worktree, repo: params.repo },
      task
    )
    return { ...placement, action: 'start' }
  }
  const { placement, selectors } = delivery
  const { workspace } = placement
  const requested = params.taskWorkspace
  const scope = workspace.kind === 'folder' ? 'folder' : 'repo'
  if (scope !== requested.scope) {
    refuse('This delivery already uses another task scope. Select it or name a distinct delivery.')
  }
  if (requested.group && requested.group !== placement.group.id) {
    refuse(
      `This delivery already belongs to Group ${placement.group.name} (${placement.group.id}).`
    )
  }
  if (
    requested.folder &&
    folderIdOfSelector(requested.folder) !== folderIdOfSelector(placement.folder.selector)
  ) {
    refuse(`This delivery already belongs to task Folder ${placement.folder.selector}.`)
  }
  if (params.repo) {
    const repo = workspace.repoId
      ? await ctx.runtime.showRepo(hostQualifiedRepoSelector(params.repo, placement.group.hostId))
      : undefined
    if (
      !repo ||
      repo.id !== workspace.repoId ||
      getRepoExecutionHostId(repo) !== placement.group.hostId
    ) {
      refuse(
        `This delivery already uses ${workspace.repoId ? `repo id:${workspace.repoId}` : 'Folder scope'}.`
      )
    }
  }
  if (
    params.worktree &&
    params.worktree !== selectors?.worktree &&
    (workspace.kind === 'new-child' ||
      params.worktree.replace(/^id:/, '') !== workspace.selector.replace(/^id:/, ''))
  ) {
    const resolved =
      workspace.kind === 'worktree'
        ? await ctx.runtime
            .showManagedTerminalWorkspace(params.worktree, placement.group.hostId)
            .catch(() => null)
        : null
    if (
      workspace.kind !== 'worktree' ||
      !resolved ||
      `id:${resolved.id}` !== workspace.selector ||
      resolved.hostId !== placement.group.hostId
    ) {
      refuse(
        `This delivery already uses ${workspace.kind === 'new-child' ? workspace.parent : workspace.selector}.`
      )
    }
  }
  const latest = resolveWorkerLineage(db, delivery.row.dispatch_id)?.latest
  const continuation = latest && db.getWorkerDispatch(latest.id)
  const origin = db.getDispatchContextById(delivery.row.dispatch_id)?.origin_ref
  const worker =
    continuation &&
    continuation.worktree_id === delivery.row.worktree_id &&
    (await matchesDeliveryOrigin(ctx.runtime, task, origin, latest.origin_ref))
      ? continuation
      : delivery.row
  return {
    ...placement,
    action: 'continue',
    dispatchId: worker.dispatch_id,
    state: worker.state,
    ...(worker.last_error ? { lastError: worker.last_error } : {})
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
      taskWorkspaceDelivery: {
        key: task.key,
        placement: plan,
        selectors: { worktree: params.worktree }
      }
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
