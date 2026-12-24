import { toast } from 'sonner'
import { useAppStore } from '@/store/index'
import { getClientCreationActionPolicy } from './client-creation-action-policy'
import type { ClientCreationAction } from './client-creation-action-policy'
import { errorMessage } from '../../../../../../shared/errors/error-message'

export function showClientCreationActionError(error: unknown): void {
  toast.error(errorMessage(error))
}

// Surface policy reasons in action paths or shortcut-driven creation fails silently despite visibility gates.
export function ensureClientCreationActionAllowed(
  worktreeId: string | null,
  action: ClientCreationAction
): boolean {
  const availability = getClientCreationActionPolicy(useAppStore.getState(), worktreeId)[action]
  if (availability.state !== 'enabled') {
    toast.error(availability.reason)
    return false
  }
  return true
}
