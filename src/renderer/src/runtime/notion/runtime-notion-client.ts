import type {
  NotionConnectionStatus,
  NotionConnectResult
} from '../../../../shared/notion/notion-types'
import type {
  NotionDataSourceSchemaResult,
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

export function notionStatus(target: RuntimeClientTarget): Promise<NotionConnectionStatus> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.status', undefined, TIMEOUT)
    : window.api.notion.status()
}

export async function notionConnect(
  target: RuntimeClientTarget,
  token: string
): Promise<NotionConnectResult> {
  const result =
    target.kind === 'environment'
      ? await callRuntimeRpc<NotionConnectResult>(target, 'notion.connect', { token }, TIMEOUT)
      : await window.api.notion.connect({ token })
  notifyNotionConnectionChanged()
  return result
}

export async function notionDisconnect(target: RuntimeClientTarget): Promise<void> {
  await (target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.disconnect', undefined, TIMEOUT)
    : window.api.notion.disconnect())
  notifyNotionConnectionChanged()
}

export function notionListDataSources(
  target: RuntimeClientTarget
): Promise<NotionListDataSourcesResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.listDataSources', undefined, TIMEOUT)
    : window.api.notion.listDataSources()
}

export function notionGetDataSourceSchema(
  target: RuntimeClientTarget,
  dataSourceId: string
): Promise<NotionDataSourceSchemaResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.getDataSourceSchema', { dataSourceId }, TIMEOUT)
    : window.api.notion.getDataSourceSchema({ dataSourceId })
}

export function notionGetTaskMappings(target: RuntimeClientTarget): Promise<NotionTaskMappings> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.getTaskMappings', undefined, TIMEOUT)
    : window.api.notion.getTaskMappings()
}

export function notionSetTaskMapping(
  target: RuntimeClientTarget,
  args: NotionSetTaskMappingArgs
): Promise<NotionSetTaskMappingResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.setTaskMapping', args, TIMEOUT)
    : window.api.notion.setTaskMapping(args)
}

export function notionListTasks(
  target: RuntimeClientTarget,
  args: NotionListTasksArgs
): Promise<NotionListTasksResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.listTasks', args, TIMEOUT)
    : window.api.notion.listTasks(args)
}

export function notionGetTask(
  target: RuntimeClientTarget,
  args: NotionGetTaskArgs
): Promise<NotionGetTaskResult> {
  return target.kind === 'environment'
    ? // Nested blocks take several Notion requests.
      callRuntimeRpc(target, 'notion.getTask', args, { timeoutMs: 90_000 })
    : window.api.notion.getTask(args)
}

export function notionUpdateTaskStatus(
  target: RuntimeClientTarget,
  args: NotionUpdateTaskStatusArgs
): Promise<NotionUpdateTaskStatusResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc(target, 'notion.updateTaskStatus', args, TIMEOUT)
    : window.api.notion.updateTaskStatus(args)
}

export function notionAddTaskComment(
  target: RuntimeClientTarget,
  args: NotionAddTaskCommentArgs
): Promise<NotionAddTaskCommentResult> {
  return target.kind === 'environment'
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
