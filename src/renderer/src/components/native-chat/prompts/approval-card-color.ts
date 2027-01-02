import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { WorkerApprovalPayload } from '#shared/orchestration/approvals/worker-approval-payload'

export const USER_CARD = 'bg-blue-100! dark:bg-blue-900!'
export const COORDINATOR_CARD = 'bg-amber-50 dark:bg-amber-950'

export function useApprovalColors(): boolean {
  return useAppStoreKey('settings', (settings) => settings?.colorApprovalCards !== false)
}

export function workerCardColor(
  approval: WorkerApprovalPayload,
  coordinatorEnabled: boolean | undefined,
  enabled: boolean
): string | undefined {
  if (!enabled || approval.state !== 'open' || !approval.allowedActions.includes('allow')) {
    return undefined
  }
  if (approval.personOnly || coordinatorEnabled === false) {
    return USER_CARD
  }
  return coordinatorEnabled ? COORDINATOR_CARD : undefined
}
