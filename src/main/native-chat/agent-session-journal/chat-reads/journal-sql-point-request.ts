import { setImmediate } from 'node:timers/promises'
import type { JournalOutlineCache } from '../outline/journal-domain-outline'
import type { JournalSqlOwner } from '../sql-writer/journal-sql-owner'
import type { JournalSqlPointRead } from '../journal-sql-point-read'
import type { JournalSqlReaderReply } from '../journal-sql-reader-protocol'

export type BackfillPromptEligibility = (sessionId: string, signal?: AbortSignal) => Promise<void>

export async function requestJournalSqlPoint(
  read: () => Promise<JournalSqlReaderReply>,
  request: JournalSqlPointRead,
  signal?: AbortSignal,
  cacheOutline?: (cache: JournalOutlineCache) => void,
  backfillPromptEligibility?: BackfillPromptEligibility
) {
  for (;;) {
    const response = await read()
    if (response.type !== 'point') {
      throw new Error('journal reader returned no point result')
    }
    const { result } = response
    if (result.kind === 'continuation-context' && result.context.promptEligibilityPending) {
      if (!backfillPromptEligibility) {
        throw new Error('continuation requires the journal prompt index')
      }
      await backfillPromptEligibility(request.sessionId, signal)
    } else if (result.kind === 'conversation-outline' && result.cache) {
      const { cache, ...outline } = result
      cacheOutline?.(cache)
      return outline
    } else {
      return result
    }
  }
}

/** The waiting handoff yields between writer pages, including on a retry after cancellation. */
export async function completeJournalPromptEligibility(
  writer: Pick<JournalSqlOwner, 'maintain'>,
  sessionId: string,
  stopped: AbortSignal,
  caller?: AbortSignal
): Promise<void> {
  const signal = caller ? AbortSignal.any([caller, stopped]) : stopped
  for (;;) {
    signal.throwIfAborted()
    const page = await writer.maintain({ kind: 'prompt-eligibility-page', sessionId })
    if (
      !page ||
      typeof page !== 'object' ||
      !('kind' in page) ||
      page.kind !== 'prompt-eligibility-page'
    ) {
      throw new Error('journal writer returned no prompt eligibility page')
    }
    if (!page.more) {
      return
    }
    await setImmediate(undefined, { signal })
  }
}
