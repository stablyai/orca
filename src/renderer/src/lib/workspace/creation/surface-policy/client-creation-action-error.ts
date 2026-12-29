import { toast } from 'sonner'
import { workspaceMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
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
  const state = useAppStore.getState()
  const availability = getClientCreationActionPolicy(state, worktreeId)[action]
  if (availability.state !== 'enabled') {
    // A team Member's shortcut has no entry on screen that offers it, so it says nothing.
    if (!workspaceMemberReason(state, worktreeId)) {
      toast.error(availability.reason)
    }
    return false
  }
  return true
}
