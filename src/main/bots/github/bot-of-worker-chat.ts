import type { Bot } from '#shared/bot-types'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import { dispatchReadsMail } from '../../runtime/orchestration/db/dispatch-mailbox-selection'
import { dispatchCreator } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { stampedActsFor } from '../access/bot-stamped-askers'
import { botOfSession } from '../chats/bot-session-tabs'
import { helperWorksFor } from '../turns/bot-read-for'

type BotWorker = { bot: Bot; working: boolean; actsFor: BotRequestAsker[] }

const botWorker = (
  bot: Bot | null | undefined,
  dispatch: DispatchContextRow | undefined
): BotWorker | null =>
  bot && dispatch
    ? {
        bot,
        working: dispatchReadsMail(dispatch),
        actsFor: dispatch.acts_for ? stampedActsFor(dispatch.acts_for) : []
      }
    : null

/** The bot whose chat started this worker's chat, also through other workers; null for any other chat.
 *  `working`: its newest task is still open, which also keeps it from moving to another workspace.
 *  After that the chat is its person's to go on in. `actsFor`: everyone that task acts for, nobody where
 *  that wasn't kept. */
export function botOfWorkerChat(
  bots: Pick<RuntimeBotsPart, 'records'>,
  orchestration: Pick<RuntimeOrchestrationPart, 'getExistingOrchestrationDbForReceipts'>,
  sessionId: string
): BotWorker | null {
  // A chat in a bot's home is that bot's, whoever started it.
  if (!bots.records.enabled() || botOfSession(bots.records, sessionId)) {
    return null
  }
  const db = orchestration.getExistingOrchestrationDbForReceipts()
  if (!db || !isOrcaSessionId(sessionId)) {
    return null
  }
  const id = db.dispatchBriefs.workerChatDispatch(canonicalOrcaSessionId(sessionId))
  const dispatch = id ? db.dispatches.getDispatchContextById(id) : undefined
  const starter = dispatch && dispatchCreator(db, dispatch).sessionId
  const bot = starter ? botOfSession(bots.records, starter) : null
  return botWorker(bot, dispatch)
}

/** `botOfWorkerChat` for any worker: one without a chat is known by the terminal its command names. */
export async function botOfWorker(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  terminal: { terminalHandle?: string; paneKey?: string } | undefined
): Promise<BotWorker | null> {
  const { bots, orchestration } = runtime.parts
  if (sessionId) {
    return botOfWorkerChat(bots, orchestration, sessionId)
  }
  const helper = bots.records.enabled()
    ? await helperWorksFor(runtime, undefined, terminal)
    : undefined
  return botWorker(helper?.bot, helper?.dispatch)
}
