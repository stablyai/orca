import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'

export function watchHomeSummarySource(
  host: Pick<StructuredAgentSessionHost, 'observeJournalPublications'>,
  sessionId: string,
  current: () => boolean,
  invalidate: () => void
) {
  const stale = Promise.withResolvers<'stale'>()
  const check = () => {
    if (!current()) {
      invalidate()
      stale.resolve('stale')
    }
  }
  const dispose = host.observeJournalPublications(sessionId, check, check)
  return { changed: stale.promise, dispose }
}
