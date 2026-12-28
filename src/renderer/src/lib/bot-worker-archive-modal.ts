import { useAppStore } from '@/store/index'
import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'

export type BotWorkerArchiveModalRequest = {
  botId: string
  hostId: ExecutionHostId
  dispatchId: string
  title: string
  branch: string | null
  worktreeId: string | null
  expectedHostId?: ExecutionHostId | null
}

export function openBotWorkerArchiveModal(request: BotWorkerArchiveModalRequest): void {
  useAppStore.getState().openModal('bot-worker-archive', {
    botId: request.botId,
    hostId: request.hostId,
    dispatchId: request.dispatchId,
    title: request.title,
    branch: request.branch,
    worktreeId: request.worktreeId,
    ...(request.expectedHostId ? { expectedHostId: request.expectedHostId } : {})
  })
}

export function readBotWorkerArchiveModalRequest(
  data: Record<string, unknown>
): BotWorkerArchiveModalRequest | null {
  if (typeof data.botId !== 'string' || typeof data.dispatchId !== 'string') {
    return null
  }
  const hostId =
    typeof data.hostId === 'string'
      ? (normalizeExecutionHostId(data.hostId) ?? LOCAL_EXECUTION_HOST_ID)
      : LOCAL_EXECUTION_HOST_ID
  const expectedHostId =
    typeof data.expectedHostId === 'string' ? normalizeExecutionHostId(data.expectedHostId) : null
  return {
    botId: data.botId,
    hostId,
    dispatchId: data.dispatchId,
    title: typeof data.title === 'string' && data.title ? data.title : data.dispatchId,
    branch: typeof data.branch === 'string' && data.branch ? data.branch : null,
    worktreeId: typeof data.worktreeId === 'string' && data.worktreeId ? data.worktreeId : null,
    ...(expectedHostId ? { expectedHostId } : {})
  }
}
