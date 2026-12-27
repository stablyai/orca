import { RuntimeBotsPart } from '../agent-session/runtime-bots-part'
import { PhoneAlertsPart } from '../push/notifications/phone-alerts-part'
import { AgentMailPart } from '../orchestration/mailbox/agent-mail-part'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'
import type { TerminalParts } from './terminal-parts'

export type ConversationParts = ReturnType<typeof createConversationParts>

/** Bots and the mail between agents. */
export function createConversationParts(
  {
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    output,
    screens,
    agents,
    input
  }: GroundParts & TerminalParts,
  later: LateParts
) {
  const bots = new RuntimeBotsPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    agents,
    input,
    mail: later.mail,
    chatHost: later.chatHost,
    commands: later.commands,
    workspaceRemoval: later.workspaceRemoval,
    projects: later.projects,
    workspaces: later.workspaces
  })
  const phoneAlerts = new PhoneAlertsPart({
    window,
    host,
    records,
    catalog,
    events,
    agents,
    bots
  })
  const mail = new AgentMailPart({
    window,
    host,
    orchestration,
    records,
    events,
    ptyHost,
    sessions,
    output,
    screens,
    agents,
    input,
    bots,
    resume: later.resume,
    workers: later.workers,
    ingestion: later.ingestion
  })
  return { bots, phoneAlerts, mail }
}
