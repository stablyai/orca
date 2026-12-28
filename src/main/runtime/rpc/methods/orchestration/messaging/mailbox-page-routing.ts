import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export async function routeAllMailboxPages(
  routePage: () => { routedCount: number; hasMore: boolean },
  signal?: AbortSignal,
  /** Throws when the reader was replaced during a yield, so no later page routes for it. */
  revalidate?: () => void
): Promise<void> {
  while (true) {
    if (signal?.aborted) {
      throw new OrchestrationError('request_aborted', 'Mailbox routing was cancelled.')
    }
    const page = routePage()
    if (!page.hasMore) {
      return
    }
    await yieldToEventLoop()
    if (signal?.aborted) {
      throw new OrchestrationError('request_aborted', 'Mailbox routing was cancelled.')
    }
    revalidate?.()
  }
}

export function createDirectMailSnapshotRouter(
  db: OrchestrationDb,
  signal?: AbortSignal,
  revalidate?: () => void
) {
  return async (
    runId: string,
    directHandle: string,
    routePage: (throughSequence: number) => { routedCount: number; hasMore: boolean }
  ): Promise<void> => {
    db.directMail.fileOwnerAnswersUnderRun(runId, directHandle)
    const throughSequence = db.directMail.getLatestUnreadDirectMessageSequenceForRun(
      runId,
      directHandle
    )
    if (throughSequence !== undefined) {
      await routeAllMailboxPages(() => routePage(throughSequence), signal, revalidate)
    }
  }
}
