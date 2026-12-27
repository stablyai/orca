import { isAiVaultAgent } from '#shared/ai-vault/contracts/ai-vault-types'
import { createThreadOwnerChangeCheck } from '../start-thread'
import type { SavedThread, SidebarThread } from '../thread-record'

/** Whether a thread can come back once its pane is closed. */
export function canReopenThread(saved: SavedThread): boolean {
  return Boolean(
    !saved.pendingClose && (saved.chat || (saved.provider && isAiVaultAgent(saved.agent)))
  )
}

/** Closes the pane of a thread just archived. False when the close could not be confirmed. */
export async function closeArchivedPane(
  thread: SidebarThread,
  record: SavedThread,
  /** The thread's record now, or undefined once it runs again. */
  idleRecord: () => SavedThread | undefined
): Promise<boolean> {
  const stale = createThreadOwnerChangeCheck(record.host)
  const stillArchived = () => {
    const now = idleRecord()
    return !stale() && now?.key === record.key && now.turn === record.turn && now.done === true
  }
  try {
    const { prepareThreadClose } = await import('../close-thread')
    const plan = await prepareThreadClose(thread, record)
    return await plan.close(() => {
      if (!stillArchived()) {
        throw new Error('Thread changed before close')
      }
      plan.check()
    })
  } catch {
    // Restored or prompted meanwhile: the pane stays on purpose.
    return !stillArchived()
  }
}
