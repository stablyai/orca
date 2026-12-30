import type { OrchestrationEntryCaller } from '../../../../orchestration/addressing/orchestration-caller-identity'
import type { TerminalQueriesPart } from '../../../../terminal/query/terminal-queries-part'
import type { TerminalRecordsPart } from '../../../../terminal/records/terminal-records-part'

const TERMINAL_HANDLE_PREFIX = 'term_'

export type CheckHandleResolutionRuntime = {
  parts: {
    records: Pick<TerminalRecordsPart, 'getTerminalPaneKey'>
    queries: Pick<TerminalQueriesPart, 'listTerminals'>
  }
}

/**
 * Expand a unique live terminal prefix for `orchestration.check`; exact, stale, mailbox, and
 * entry-authenticated callers stay untouched so existing authority checks decide (#17874).
 */
export async function resolveCheckTerminalHandle(
  runtime: CheckHandleResolutionRuntime,
  handle: string,
  options?: {
    orchestrationCaller?: OrchestrationEntryCaller
    isRecordedWorker?: () => boolean
  }
): Promise<string> {
  // Entry-resolved peer and session callers already bound their identity; never rewrite them.
  if (options?.orchestrationCaller !== undefined) {
    return handle
  }
  // Only non-empty `term_<prefix>` handles can name a live terminal; mailbox addresses stay untouched.
  if (
    !handle.startsWith(TERMINAL_HANDLE_PREFIX) ||
    handle.length <= TERMINAL_HANDLE_PREFIX.length
  ) {
    return handle
  }
  if (runtime.parts.records.getTerminalPaneKey(handle)) {
    return handle
  }
  // Keep recorded worker handles untouched so remint recovery and stale-worker fences never
  // redirect onto another terminal whose handle happens to share the same prefix.
  if (options?.isRecordedWorker?.()) {
    return handle
  }
  const { terminals, truncated } = await runtime.parts.queries.listTerminals(undefined, undefined, {
    includeVisualLayouts: false
  })
  // A truncated page cannot prove the prefix is unique; leave the handle for authority checks.
  if (truncated) {
    return handle
  }
  const matches = [...new Set(terminals.map((terminal) => terminal.handle))].filter((candidate) =>
    candidate.startsWith(handle)
  )
  return matches.length === 1 ? (matches[0] ?? handle) : handle
}
