import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { isOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import { readBotConversationActsFor } from '../../../../../bots/bot-conversation-acts-for'
import type { BotActingTurn } from '../../../../../bots/bot-request-asker'
import { readTurnWindow } from '../../../../../bots/bot-turn-window'
import { personSendsOf } from '../../../../../bots/bot-typed-in-orca'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botTurnLookups, botTurnPeople } from './bot-turn-read'

/** Whom the running turn acts for, from exactly the messages it accepted and their sends, against
 *  the conversation's recorded acts-for alone (none reads as unknown). Null when they open nothing. */
export function readAcceptedBotTurn(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sessionId: string,
  accepted: {
    messages: readonly AgentJournalRenderItem[]
    submissions: readonly AgentJournalSubmission[]
  }
): BotActingTurn | null {
  const key = runtime.getExternalConversationSeam()?.replyTarget(chatPaneKey(sessionId))?.key
  const conversation = key ? { source: key.source, externalId: key.externalId } : null
  const root = isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
  const actsFor = readBotConversationActsFor(runtime, root)?.actsFor ?? [{ kind: 'unknown' }]
  const lookups = botTurnLookups(
    runtime,
    db,
    sessionId,
    conversation,
    actsFor,
    botTurnPeople(runtime, sessionId)
  )
  return readTurnWindow(accepted.messages, 0, lookups, personSendsOf(accepted.submissions))
}
