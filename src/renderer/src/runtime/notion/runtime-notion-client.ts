import type {
  NotionAssignConnectionResult,
  NotionConnectionStatus,
  NotionConnectResult
} from '../../../../shared/notion/notion-types'
import type {
  NotionDataSourceSchemaResult,
  NotionGetDataSourceSchemaArgs,
  NotionListDataSourcesResult,
  NotionSetTaskMappingArgs,
  NotionSetTaskMappingResult,
  NotionTaskMappings
} from '../../../../shared/notion/notion-task-source'
import type {
  NotionGetTaskArgs,
  NotionGetTaskResult,
  NotionListTasksArgs,
  NotionListTasksResult
} from '../../../../shared/notion/notion-tasks'
import type {
  NotionAddTaskCommentArgs,
  NotionAddTaskCommentResult,
  NotionUpdateTaskStatusArgs,
  NotionUpdateTaskStatusResult
} from '../../../../shared/notion/notion-write-back'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { BoardTicket } from '../../../../packages/quibo/src/tickets/board-tickets'
import type { NotionBoardResult } from '../../../../shared/notion/notion-board'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

const TIMEOUT = { timeoutMs: 30_000 }
const connectionListeners = new Set<() => void>()

export function subscribeNotionConnectionChanged(listener: () => void): () => void {
  connectionListeners.add(listener)
  return () => {
    connectionListeners.delete(listener)
  }
}

function notifyNotionConnectionChanged(): void {
  for (const listener of connectionListeners) {
    listener()
  }
}

/** The desktop bridge takes no organisation; the RPC does, here and on a paired computer. */
function usesRpc(target: RuntimeClientTarget, organisationId: string | undefined): boolean {
  return target.kind === 'environment' || organisationId !== undefined
}

/** A host that ignored the organisation answers from its one shared connection, so drop that answer. */
function answerFor<T extends { ok: boolean; organisationId?: string }>(
  organisationId: string | undefined,
  result: T
): T {
  if (organisationId !== undefined && result.ok && result.organisationId !== organisationId) {
    throw new Error('Update Quibo on that computer to see the Notion tasks of this organisation.')
  }
  return result
}

export function notionStatus(
  target: RuntimeClientTarget,
  organisationId?: string
): Promise<NotionConnectionStatus> {
  return usesRpc(target, organisationId)
    ? callRuntimeRpc(target, 'notion.status', { organisationId }, TIMEOUT)
    : window.api.notion.status()
}

export async function notionConnect(
  target: RuntimeClientTarget,
  token: string,
  organisationId?: string
): Promise<NotionConnectResult> {
  const result = usesRpc(target, organisationId)
    ? await callRuntimeRpc<NotionConnectResult>(
        target,
        'notion.connect',
        { token, organisationId },
        TIMEOUT
      )
    : await window.api.notion.connect({ token })
  notifyNotionConnectionChanged()
  return result
}

export async function notionDisconnect(
  target: RuntimeClientTarget,
  organisationId?: string
): Promise<void> {
  await (usesRpc(target, organisationId)
    ? callRuntimeRpc(target, 'notion.disconnect', { organisationId }, TIMEOUT)
    : window.api.notion.disconnect())
  notifyNotionConnectionChanged()
}

/** Gives the shared connection to one organisation. */
export async function notionAssignConnection(
  target: RuntimeClientTarget,
  organisationId: string
): Promise<NotionAssignConnectionResult> {
  const result = await callRuntimeRpc<NotionAssignConnectionResult>(
    target,
    'notion.assignConnection',
    { organisationId },
    TIMEOUT
  )
  notifyNotionConnectionChanged()
  return result
}

export function notionListDataSources(
  target: RuntimeClientTarget,
  organisationId?: string
): Promise<NotionListDataSourcesResult> {
  return usesRpc(target, organisationId)
    ? callRuntimeRpc(target, 'notion.listDataSources', { organisationId }, TIMEOUT)
    : window.api.notion.listDataSources()
}

export function notionGetDataSourceSchema(
  target: RuntimeClientTarget,
  args: NotionGetDataSourceSchemaArgs
): Promise<NotionDataSourceSchemaResult> {
  return usesRpc(target, args.organisationId)
    ? callRuntimeRpc(target, 'notion.getDataSourceSchema', args, TIMEOUT)
    : window.api.notion.getDataSourceSchema(args)
}

export function notionGetTaskMappings(
  target: RuntimeClientTarget,
  organisationId?: string
): Promise<NotionTaskMappings> {
  return usesRpc(target, organisationId)
    ? callRuntimeRpc(target, 'notion.getTaskMappings', { organisationId }, TIMEOUT)
    : window.api.notion.getTaskMappings()
}

export async function notionSetTaskMapping(
  target: RuntimeClientTarget,
  args: NotionSetTaskMappingArgs
): Promise<NotionSetTaskMappingResult> {
  const result = usesRpc(target, args.organisationId)
    ? await callRuntimeRpc<NotionSetTaskMappingResult>(
        target,
        'notion.setTaskMapping',
        args,
        TIMEOUT
      )
    : await window.api.notion.setTaskMapping(args)
  notifyNotionConnectionChanged()
  return result
}

export async function notionListTasks(
  target: RuntimeClientTarget,
  args: NotionListTasksArgs
): Promise<NotionListTasksResult> {
  return answerFor(
    args.organisationId,
    usesRpc(target, args.organisationId)
      ? await callRuntimeRpc<NotionListTasksResult>(target, 'notion.listTasks', args, TIMEOUT)
      : await window.api.notion.listTasks(args)
  )
}

export async function notionGetTask(
  target: RuntimeClientTarget,
  args: NotionGetTaskArgs
): Promise<NotionGetTaskResult> {
  return answerFor(
    args.organisationId,
    usesRpc(target, args.organisationId)
      ? // Nested blocks take several Notion requests.
        await callRuntimeRpc<NotionGetTaskResult>(target, 'notion.getTask', args, {
          timeoutMs: 90_000
        })
      : await window.api.notion.getTask(args)
  )
}

export function notionUpdateTaskStatus(
  target: RuntimeClientTarget,
  args: NotionUpdateTaskStatusArgs
): Promise<NotionUpdateTaskStatusResult> {
  return usesRpc(target, args.organisationId)
    ? callRuntimeRpc(target, 'notion.updateTaskStatus', args, TIMEOUT)
    : window.api.notion.updateTaskStatus(args)
}

export function notionAddTaskComment(
  target: RuntimeClientTarget,
  args: NotionAddTaskCommentArgs
): Promise<NotionAddTaskCommentResult> {
  return usesRpc(target, args.organisationId)
    ? callRuntimeRpc(target, 'notion.addTaskComment', args, TIMEOUT)
    : window.api.notion.addTaskComment(args)
}

export function notionListBoardTickets(target: RuntimeClientTarget): Promise<BoardTicket[]> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.listBoardTickets', undefined, TIMEOUT)
    : window.api.notion.listBoardTickets()
}

export function notionSyncBoardTickets(target: RuntimeClientTarget): Promise<NotionBoardResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.syncBoardTickets', undefined, { timeoutMs: 120_000 })
    : window.api.notion.syncBoardTickets()
}
