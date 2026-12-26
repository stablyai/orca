import type { PiAgentKind } from '../../../../shared/agent-launch/catalog/pi-agent-kind'

/** Attribute between-turn compaction to the finished reply so the host can announce completion before compaction ends. */
export function getPiAgentStatusCompactionHandlerSourceLines(kind: PiAgentKind): string[] {
  if (kind !== 'pi') {
    return []
  }

  return [
    '  // Why: set only from a finished reply until its settle post, so a later /compact names no old turn.',
    '  let replyFinishedAt: number | undefined',
    '  let replyAborted = false',
    '  let replyFailed = false',
    '',
    '  function clearReplyFinish(): void {',
    '    replyFinishedAt = undefined',
    '    replyAborted = false',
    '    replyFailed = false',
    '  }',
    '',
    '  function takeCompletedReplyFields(): Record<string, unknown> {',
    '    const fields = replyAborted',
    '      ? { interrupted: true }',
    '      : replyFailed ? { turn_failed: true }',
    '      : replyFinishedAt === undefined ? {} : { turn_completed_at: replyFinishedAt }',
    '    clearReplyFinish()',
    '    return fields',
    '  }',
    '',
    '  // Why: a run cut off mid-tool, failed or aborted has no finished reply to announce.',
    '  function recordReplyFinish(event): void {',
    '    let reply: { stopReason?: unknown; errorMessage?: unknown } | undefined',
    '    for (const message of Array.isArray(event?.messages) ? event.messages : []) {',
    "      if (message?.role === 'assistant') reply = message",
    '    }',
    "    const finished = reply?.stopReason === 'stop' || reply?.stopReason === 'length'",
    '    replyFinishedAt = finished && !isOmpRuntime() ? Date.now() : undefined',
    // A cancel during a tool call ends as an error carrying the abort message.
    "    replyAborted = reply?.stopReason === 'aborted' || (reply?.stopReason === 'error' && /aborted/i.test(String(reply?.errorMessage ?? '')))",
    "    replyFailed = reply?.stopReason === 'error'",
    '  }',
    '',
    // Esc during Pi's retry backoff: the last reply is the error, but the user ended the run.
    // Registered before the handler that posts the settle.
    "  onStatus('agent_settled', (event) => {",
    '    if (event?.aborted === true && replyFailed) replyAborted = true',
    '  })',
    '',
    "  onStatus('session_before_compact', (event, ctx) => {",
    '    if (replyFinishedAt === undefined || isHeldByChildren()) return',
    // Overflow retries and queued messages continue the turn after compaction.
    "    if (event?.willRetry === true || event?.reason === 'overflow') return",
    "    if (typeof ctx?.hasPendingMessages === 'function' && ctx.hasPendingMessages()) return",
    "    post('compaction_start', { turn_completed_at: replyFinishedAt })",
    '  })',
    ''
  ]
}
