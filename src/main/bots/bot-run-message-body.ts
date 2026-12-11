// The body of a message Orca sends a bot's session, and the run fields an automation run adds to it.
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AutomationTriggeredBy } from '../../shared/bots/bot-acts-for'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { BotRunSend } from './bot-run-turn-watch'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { StructuredAgentSessionFirstMessage } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-create'

/** What Orca writes on an automation run's message: where what the bot learns came from, who did
 *  the event, and the run itself for the chat's row. */
export type BotRunFields = {
  memorySource?: string
  triggeredBy?: AutomationTriggeredBy
  automationRun?: AutomationRunMessage
  images?: readonly { path: string }[]
  /** The prompt's message id; an automation run's is derived from the run so a restart finds its turn. */
  messageId?: string
  /** Asked synchronously right before the prompt is sent; false withdraws it. */
  beforeDelivery?: () => boolean
  /** The chat's journal took the prompt, so it runs even if the run's launch limit ends now. */
  admitted?: (send: BotRunSend) => void
}

/** Every send of a run's prompt asks this last: a withdrawn run (it already failed) sends nothing. */
export function assertBotRunWanted(run: Pick<BotRunFields, 'beforeDelivery'> | undefined): void {
  if (run?.beforeDelivery?.() === false) {
    throw Object.assign(new Error('This run had already failed to start, so Orca withdrew it.'), {
      name: 'AbortError'
    })
  }
}

/** An automation run's send asks `stillWanted` again as the chat's journal admits it, and tells the
 *  run once it did, with the send its turn is found by. Other sends add neither. */
export function botRunAdmission(
  run: Pick<BotRunFields, 'beforeDelivery' | 'admitted'> | undefined,
  stillWanted: () => void,
  sessionId: string,
  clientMessageId: string,
  body: Parameters<typeof agentSessionSendBodyFingerprint>[1]
): { admitting?: () => void; admitted?: () => void } {
  const admitted = run?.admitted
  return {
    ...(run?.beforeDelivery ? { admitting: stillWanted } : {}),
    ...(admitted
      ? {
          admitted: () =>
            admitted({
              sessionId,
              clientMessageId,
              fingerprint: agentSessionSendBodyFingerprint(sessionId, body)
            })
        }
      : {})
  }
}

/** Whether a turn's message is an automation run rather than a person's message. */
export function isBotAutomationRunMessage(
  message?: Pick<AgentJournalMessageItem, 'origin' | 'automationRun'>
): boolean {
  return message?.origin === 'automation-run' || Boolean(message?.automationRun)
}

/** A message to a bot's session, as native chat sends it. */
export function botMessageBody(
  text: string,
  { memorySource, triggeredBy, automationRun, images = [] }: BotRunFields = {}
): StructuredAgentSessionFirstMessage['body'] {
  const imageBlocks = images.map(({ path }) => ({ type: 'image-ref' as const, path }))
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }, ...imageBlocks],
    ...(memorySource ? { memorySource } : {}),
    ...(memorySource && triggeredBy ? { triggeredBy } : {}),
    ...(automationRun ? { origin: 'automation-run' as const, automationRun } : {})
  }
}
