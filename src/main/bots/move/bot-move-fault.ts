import { storageCapacityErrorCode } from '#shared/errors/storage-capacity-error'

/** What an error of one step means for the move. Null: a fault that no step expects. */
export function botMoveFault(error: unknown): 'disk' | 'changed' | null {
  if (storageCapacityErrorCode(error)) {
    return 'disk'
  }
  const message = error instanceof Error ? error.message : ''
  // Another account: the next try asks both computers first, and then says so.
  return message === 'bot_move_changed' || message === 'bot_move_other_account' ? 'changed' : null
}

/** What `work` failed with, or null. Any other fault is thrown. */
export async function botMoveFaultOf(
  work: Promise<void>
): Promise<{ reason: 'disk' | 'changed' } | null> {
  try {
    await work
    return null
  } catch (error) {
    const reason = botMoveFault(error)
    if (!reason) {
      throw error
    }
    return { reason }
  }
}
