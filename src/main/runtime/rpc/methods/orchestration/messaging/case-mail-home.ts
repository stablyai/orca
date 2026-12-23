// Strict case mail keeps peer bots out of Home Chats: a person's Home is for their own intake, not a
// case thread another Orca's bot can address. Owner and automation mail stays as it was.
import { botOfAddress, parseBotAddress } from '../../../../../../shared/bot-roster'
import { botHomes } from '../../../../../../shared/bots/bot-home-of'
import {
  isOrcaSessionId,
  parseOrcaSessionAddress
} from '../../../../../../shared/agent-session/identity/orca-session-address'
import { canonicalOrcaSessionId } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { currentRunCoordinatorOrcaSessionId } from '../../../../orchestration/db/runs/run-coordinator-orca-session'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { botOfSession } from '../../../../../bots/bot-session-tabs'
import type { OrchestrationPartyIdentity } from '../../../../../../shared/orchestration/mailbox/orchestration-party-identity'

/** Stable refusal for peer mail addressed to a Home Chat. */
export const CASE_MAIL_HOME_REFUSAL = 'bot_home_mail_refused'

function sessionRoot(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

/** Every current Home session: the owner's and each usable account share's, also as another
 *  teammate's copy lists them. */
function homeSessions(
  bot: Parameters<typeof botHomes>[0] & { shareViewer?: BotShareViewer }
): string[] {
  const sessions = botHomes(bot).map((home) => home.sessionId)
  const viewer = bot.shareViewer
  if (viewer && !bot.shares) {
    if (viewer.ownerHomeSessionId) {
      sessions.push(viewer.ownerHomeSessionId)
    }
    for (const teammate of viewer.teammates) {
      if (teammate.homeSessionId) {
        sessions.push(teammate.homeSessionId)
      }
    }
  }
  return sessions
}

type BotShareViewer = {
  ownerHomeSessionId?: string
  teammates: readonly { homeSessionId?: string }[]
}

/** The session an address names: a chat address, a bare session id, or a Run's current coordinator. */
function recipientSessionId(recipient: string, db: OrchestrationDb): string | null {
  if (recipient.startsWith('run:')) {
    const run = db.getRun(recipient.slice('run:'.length))
    return run ? currentRunCoordinatorOrcaSessionId(run) : null
  }
  if (recipient.startsWith('dispatch:')) {
    return (
      db.getDispatchContextById(recipient.slice('dispatch:'.length))?.assignee_orca_session_id ??
      null
    )
  }
  const address = parseOrcaSessionAddress(recipient)
  if (address) {
    return address
  }
  const chat = recipient.startsWith('chat:') ? recipient.slice('chat:'.length) : recipient
  const chatAddress = parseOrcaSessionAddress(chat)
  if (chatAddress) {
    return chatAddress
  }
  return isOrcaSessionId(chat) ? chat : null
}

/** The bots whose current Home Chat `recipient` names (a bot alias names one even before its Home is
 *  made, since that address reaches it). */
function homeOwnerIds(
  runtime: OrcaRuntimeService,
  recipient: string,
  db: OrchestrationDb
): Set<string> {
  const owners = new Set<string>()
  const name = parseBotAddress(recipient)
  if (name !== null) {
    const bot = botOfAddress(runtime.bots.list(), name)
    if (bot) {
      owners.add(bot.id)
    }
    return owners
  }
  const session = recipientSessionId(recipient, db)
  if (!session) {
    return owners
  }
  const root = sessionRoot(session)
  for (const bot of runtime.bots.list()) {
    if (homeSessions(bot).some((home) => sessionRoot(home) === root)) {
      owners.add(bot.id)
    }
  }
  return owners
}

/** Whether `recipient` names a bot Home Chat now (owner or account), including a Run alias for one.
 *  Read-only, so migration checks can ask it without sending anything. */
export function isCaseMailHome(
  runtime: OrcaRuntimeService,
  recipient: string,
  db: OrchestrationDb = runtime.getOrchestrationDb()
): boolean {
  return homeOwnerIds(runtime, recipient, db).size > 0
}

type MailSender = Pick<OrchestrationPartyIdentity, 'address' | 'paneKey' | 'orcaSessionId'>

export function guardPeerHome(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sender: MailSender,
  to: string,
  peerCaller = false
): void {
  if (db.isCaseMailStrict()) {
    assertPeerMailNotHome(runtime, to, isPeerMailSender(runtime, db, sender, to, peerCaller), db)
  }
}

export function guardGroupPeerHomes(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sender: MailSender,
  recipients: readonly { to: string }[]
): void {
  if (db.isCaseMailStrict()) {
    for (const { to } of recipients) {
      assertPeerMailNotHome(runtime, to, isPeerMailSender(runtime, db, sender, to), db)
    }
  }
}

/** Whether mail from `sender` to `recipient` comes from another bot's agent rather than the bot's own
 *  turn: a bound chat session, or the worker's owner. A worker mailing the exact chat that started it,
 *  or that Dispatch's Run, is its own mail; so is a bot mailing its own Home. An authenticated paired
 *  caller is always peer mail. Owner and automation senders are not bots, so they are never peer. */
export function isPeerMailSender(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  sender: MailSender,
  recipient: string,
  peerCaller = false
): boolean {
  if (peerCaller) {
    return true
  }
  const dispatch = db.getActiveDispatchForIdentity(sender.address, sender.paneKey ?? undefined)
  const workerOwner = dispatch?.creator_orca_session_id ?? null
  const boundBot = sender.orcaSessionId ? botOfSession(runtime.bots, sender.orcaSessionId) : null
  const ownerBot = boundBot ?? (workerOwner ? botOfSession(runtime.bots, workerOwner) : null)
  if (!ownerBot) {
    return false
  }
  if (homeOwnerIds(runtime, recipient, db).has(ownerBot.id)) {
    return false
  }
  const creator = workerOwner ?? sender.orcaSessionId
  if (dispatch && creator) {
    const named = recipientSessionId(recipient, db)
    const toCreator = named !== null && sessionRoot(named) === sessionRoot(creator)
    if (toCreator || recipient === `run:${dispatch.run_id}`) {
      return false
    }
  }
  return true
}

/** Refuses peer mail to a Home Chat only when strict case mail is on; owner and automation mail
 *  passes `peer: false` and is never refused. */
export function assertPeerMailNotHome(
  runtime: OrcaRuntimeService,
  recipient: string,
  peer: boolean,
  db: OrchestrationDb = runtime.getOrchestrationDb()
): void {
  if (!peer || !db.isCaseMailStrict() || !isCaseMailHome(runtime, recipient, db)) {
    return
  }
  throw new OrchestrationError(
    CASE_MAIL_HOME_REFUSAL,
    'Strict case mail does not deliver to a bot Home Chat. Address the case chat or an established non-Home thread instead. Nothing was sent.',
    { effectsApplied: false }
  )
}
