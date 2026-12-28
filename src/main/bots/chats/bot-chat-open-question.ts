import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { journalSqlReads } from '../../native-chat/agent-session-journal/journal-sql-reads'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'

// ASCII, full-width, Arabic and Armenian question marks, then only closing marks or quotes.
const ENDS_IN_QUESTION = /[?？؟՞][\s*_`"')\]”’]*$/

/** Whether the chat's newest answer ends in a question nobody has replied to: no turn came after it.
 *  Unreadable counts as asking, so a sweep never hides one it could not rule out. */
export async function chatEndsInQuestion(
  host: StructuredAgentSessionHost,
  sessionId: OrcaSessionId
): Promise<boolean> {
  try {
    const { snapshot } = await journalSqlReads(
      host.deps.journalDatabase.readers,
      sessionId
    ).operationWindow({ latestTurns: 1, turnShape: true, anchorsOnly: true, indexedOnly: true })
    const answer = snapshot.items.findLast(
      ({ body }) => body.kind === 'message' && body.role === 'assistant'
    )?.body
    const text =
      answer?.kind === 'message'
        ? answer.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n')
        : ''
    return ENDS_IN_QUESTION.test(text.trimEnd())
  } catch {
    return true
  }
}
