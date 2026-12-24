import { startSpan } from '../../observability/tracer'

/** A span, not a console line, because only spans reach the log file of a packaged app. */
export function logVoiceCallEnd(reason: string, callId: string, startedAt?: number): void {
  startSpan('voice.call-ended', {
    kind: 'server',
    attributes: {
      reason: reason.slice(0, 200),
      callId,
      callMs: startedAt === undefined ? null : Math.round(performance.now() - startedAt)
    }
  }).end()
}
