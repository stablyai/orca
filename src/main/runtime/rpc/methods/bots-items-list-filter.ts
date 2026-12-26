import type { OrcaRuntimeService } from '../../orca-runtime'
import { orchestrationReader } from '../../orchestration/db/reader-worker/orchestration-reader-client'
import { OrchestrationError } from '../../orchestration/orchestration-error'
import { parseCursor, parseItemLink } from './bots-items-write-support'

const DIRECT = 'direct:'

/** A page must keep the first page's matching rule even if the lineage reader recovers or fails. */
export async function itemListFilter(
  runtime: OrcaRuntimeService,
  rawLink: string | undefined,
  rawCursor: string | undefined
) {
  const link = rawLink !== undefined ? parseItemLink(rawLink) : undefined
  const direct =
    link?.kind === 'dispatch' &&
    rawCursor !== undefined &&
    rawCursor.startsWith(DIRECT) &&
    rawCursor.length > DIRECT.length
  const cursor = parseCursor(direct ? rawCursor.slice(DIRECT.length) : rawCursor)
  let dispatchRefs: string[] | undefined
  let dispatchLinkExactOnly = direct
  if (link?.kind === 'dispatch' && !direct) {
    try {
      const db = runtime.getOrchestrationDb()
      dispatchRefs = await orchestrationReader().read(db, 'dispatchItemLinkRefs', {
        dispatchId: link.ref
      })
    } catch {
      if (cursor) {
        throw new OrchestrationError(
          'runtime_unavailable',
          'Could not check related dispatches. Retry this page with the same cursor.',
          { retryable: true }
        )
      }
      dispatchLinkExactOnly = true
    }
  }
  return {
    query: {
      ...(dispatchRefs ? { dispatchRefs } : link ? { link } : {}),
      ...(cursor ? { cursor } : {})
    },
    dispatchLinkExactOnly,
    cursorPrefix: dispatchLinkExactOnly ? DIRECT : ''
  }
}
