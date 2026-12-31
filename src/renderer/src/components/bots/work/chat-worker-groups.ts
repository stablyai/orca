import { sessionWorkerLook } from '@/lib/orchestration-session-worker-status'
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '#shared/orchestration-session-workers'

type ChatWorkerGroup = 'needsYou' | 'working' | 'idle' | 'ended'

/** Most urgent first; each group keeps the host's order. */
export const CHAT_WORKER_GROUPS: readonly ChatWorkerGroup[] = [
  'needsYou',
  'working',
  'idle',
  'ended'
]

export function chatWorkerGroupLabel(
  group: ChatWorkerGroup,
  t: (key: string, fallback: string) => string
): string {
  switch (group) {
    case 'needsYou':
      return t('bots.activity.needsYou', 'Needs you')
    case 'working':
      return t('bots.activity.working', 'Working')
    case 'idle':
      return t('bots.activity.idle', 'Idle')
    case 'ended':
      return t('bots.activity.completed', 'Completed')
  }
}

export function chatWorkerGroup(worker: OrchestrationSessionWorker): ChatWorkerGroup {
  if (!sessionWorkerIsRunning(worker)) {
    return 'ended'
  }
  const { group } = sessionWorkerLook(worker)
  return group === 'needsYou' || group === 'working' ? group : 'idle'
}

export function groupChatWorkers(
  workers: readonly OrchestrationSessionWorker[]
): Record<ChatWorkerGroup, OrchestrationSessionWorker[]> {
  const groups: Record<ChatWorkerGroup, OrchestrationSessionWorker[]> = {
    needsYou: [],
    working: [],
    idle: [],
    ended: []
  }
  for (const worker of workers) {
    groups[chatWorkerGroup(worker)].push(worker)
  }
  return groups
}
