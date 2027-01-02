import type { Bot } from '#shared/bot-types'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import { canonicalOrcaSessionId } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import type { DispatchContextRow } from '../../runtime/orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { OrchestrationCompatibilityEvidence } from '#shared/orchestration/orchestration-compatibility-evidence'
import { dispatchReadsMail } from '../../runtime/orchestration/db/dispatch-mailbox-selection'
import { dispatchCreator } from '../../runtime/rpc/methods/orchestration/messaging/bot-recipient'
import { stampedActsFor } from '../access/bot-stamped-askers'
import { botOfSession } from '../chats/bot-session-tabs'

type BotWorker = { bot: Bot; taskId: string; working: boolean; actsFor: BotRequestAsker[] }

export function workerOf(
  bots: Pick<RuntimeBotsPart, 'records'>,
  db: OrchestrationDb,
  dispatch: DispatchContextRow | undefined
): BotWorker | null {
  const starter = dispatch && dispatchCreator(db, dispatch).sessionId
  const bot = starter ? botOfSession(bots.records, starter) : null
  return dispatch && bot
    ? {
        bot,
        taskId: dispatch.id,
        working: dispatchReadsMail(dispatch),
        actsFor: dispatch.acts_for ? stampedActsFor(dispatch.acts_for) : []
      }
    : null
}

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
  return workerOf(bots, db, id ? db.dispatches.getDispatchContextById(id) : undefined)
}

/** `botOfWorkerChat` for any worker: one without a chat is known by the terminal its command names, on
 *  this computer alone, and by that terminal's newest task alone. */
export function botOfWorker(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined,
  terminal: OrchestrationCompatibilityEvidence | undefined
): BotWorker | null {
  const { bots, orchestration, records } = runtime.parts
  if (sessionId) {
    return botOfWorkerChat(bots, orchestration, sessionId)
  }
  const { terminalHandle, paneKey, host } = terminal ?? {}
  if (host || !(terminalHandle || paneKey) || !bots.records.enabled()) {
    return null
  }
  // A restart gives the pane a new handle; its shell keeps the old one.
  const handle = (paneKey && records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle || ''
  const db = orchestration.getExistingOrchestrationDbForReceipts()
  const dispatch = db?.dispatchLookup.getLatestDispatchForTerminal(handle, paneKey)
  const started = dispatch?.process_incarnation
  const running = started && records.getTerminalProcessIncarnation(handle)
  // Another process in the same pane is not that worker. An unknown one still counts, or a real worker
  // would write with the owner's sign-in.
  return db && !(running && running !== started) ? workerOf(bots, db, dispatch) : null
}
