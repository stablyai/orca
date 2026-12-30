// Whose work a chat or a worker is: the one host-side answer every reader of it uses (an agent's status,
// the Chats person filter, a worker's starter). A chat is a teammate's when its acts-for stamp names
// that one teammate alone (`soleTeammateOfActsFor`; a Home, whose Home it is), or when their request
// made it for them and someone else (`requestSender`); a worker is the stamp (`starter_person`) on
// the Dispatch that started its Run, whatever chat it sits under. Everything else (connector
// members, unknown askers, several people, unnamed starters, legacy) runs in the owner's workspace
// and is his. A removed teammate's work stays theirs.
import { automationHomeOf, sameBotHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { AutomationBotTarget } from '#shared/automation-bot-target'
import type { Bot } from '#shared/bot-types'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { parsePersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  readDispatchStarters,
  readTaskCreatorStarters
} from '../../runtime/orchestration/db/dispatch-context/dispatch-starters'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { TerminalRecordsPart } from '../../runtime/terminal/records/terminal-records-part'
import {
  readBotConversationActsFor,
  readBotConversationActsForMany,
  type BotConversationActsForSources
} from '../access/bot-conversation-acts-for'
import { chatWorkPerson, type WorkPerson } from './chat-work-person'

export { chatWorkPerson, type WorkPerson }

export type WorkPersonSources = BotConversationActsForSources & {
  parts: {
    bots: { records: { list: () => readonly Pick<Bot, 'shares'>[] } }
    records: Pick<TerminalRecordsPart, 'getTerminalHandleForPaneKey'>
  }
}

/** A Run's person, by its Dispatch's `starter_person`: `account:<id>` a teammate, anything else (the
 *  owner, an unnamed starter, null from before stamping) the owner. */
export function runWorkPerson(starterPerson: string | null): WorkPerson {
  const accountId = starterPerson?.startsWith('account:')
    ? starterPerson.slice('account:'.length)
    : ''
  return accountId ? { accountId } : 'owner'
}

/** Whether work is `reader`'s own. */
export function isWorkOf(person: WorkPerson, reader: BotHomeOf): boolean {
  return sameBotHome(person, reader)
}

export const isOwnerWork = (person: WorkPerson): boolean => isWorkOf(person, 'owner')

function hasAccountShare(sources: { parts: Pick<WorkPersonSources['parts'], 'bots'> }): boolean {
  return sources.parts.bots.records
    .list()
    .some((bot) => bot.shares?.some((share) => share.kind === 'account'))
}

/** Whose work a structured session is: its worker Dispatch's starter, else its acts-for stamp, else the owner. */
export function workPersonOfSession(sources: WorkPersonSources, sessionId: string): WorkPerson {
  if (!hasAccountShare(sources)) {
    return 'owner'
  }
  const db = sources.parts.orchestration.getExistingOrchestrationDb()
  if (!db) {
    return 'owner'
  }
  const worker = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const run = worker
    ? db.dispatchLookup.getLatestDispatchForTerminal(worker.handle, worker.paneKey)
    : undefined
  if (worker && run) {
    return runWorkPerson(run.starter_person)
  }
  const root = createChatOrcaSessionIdResolver()(sessionId)
  return chatWorkPerson(readBotConversationActsFor(sources, root, db))
}

/** Whose work an agent pane is: structured chat session, teammate `person:` workspace, or live terminal worker Dispatch; else the owner. */
export function workPersonOfPane(
  sources: WorkPersonSources,
  paneKey: string,
  worktreeId?: string | null
): WorkPerson {
  const person = worktreeId ? parsePersonWorkspaceKey(worktreeId) : null
  if (person) {
    return { accountId: person.accountId }
  }
  if (!hasAccountShare(sources)) {
    return 'owner'
  }
  const sessionId = structuredAgentSessionIdOfTab(parsePaneKey(paneKey)?.tabId ?? '')
  if (sessionId !== null) {
    return workPersonOfSession(sources, sessionId)
  }
  const run = sources.parts.orchestration
    .getExistingOrchestrationDb()
    ?.dispatchLookup.findActiveDispatchForAssignee(
      sources.parts.records.getTerminalHandleForPaneKey(paneKey) ?? '',
      paneKey
    )
  return run ? runWorkPerson(run.starter_person) : 'owner'
}

export const isOwnerWorkSession = (sources: WorkPersonSources, sessionId: string): boolean =>
  isOwnerWork(workPersonOfSession(sources, sessionId))

export const isOwnerWorkPane = (
  sources: WorkPersonSources,
  paneKey: string,
  worktreeId?: string | null
): boolean => isOwnerWork(workPersonOfPane(sources, paneKey, worktreeId))

export const workPersonOfAutomation = (
  sources: WorkPersonSources,
  target: Pick<AutomationBotTarget, 'home' | 'chat'> | undefined
): WorkPerson =>
  target
    ? automationHomeOf(target, (sessionId) => workPersonOfSession(sources, sessionId))
    : 'owner'

/** Many chats', Dispatches' and Tasks' people in three indexed reads. A Dispatch or Task with no row
 *  here is absent, for its caller's own fallback; a Task is the Run that made its workspace (its first
 *  Dispatch), which a later retry by someone else does not change. */
export function readWorkPeople(
  sources: BotConversationActsForSources,
  ids: {
    chats?: readonly { chatId: string; whoseHome?: BotHomeOf }[]
    dispatchIds?: readonly string[]
    taskIds?: readonly string[]
  }
): {
  chats: Map<string, WorkPerson>
  dispatches: Map<string, WorkPerson>
  tasks: Map<string, WorkPerson>
} {
  // No database yet: no stamped chat, Dispatch or Task.
  const db = sources.parts.orchestration.getExistingOrchestrationDb()
  const chats = ids.chats ?? []
  // Both an unstamped chat and one stamped solely for the owner read as the owner, even in a teammate's list.
  const stamps = readBotConversationActsForMany(
    sources,
    chats.filter((chat) => !chat.whoseHome).map((chat) => chat.chatId),
    db,
    'work-person'
  )
  const people = <K>(rows: Map<K, string | null>) =>
    new Map([...rows].map(([key, starter]) => [key, runWorkPerson(starter)]))
  return {
    chats: new Map(
      chats.map((chat) => [chat.chatId, chatWorkPerson(stamps.get(chat.chatId), chat.whoseHome)])
    ),
    dispatches: people(db ? readDispatchStarters(db, ids.dispatchIds ?? []) : new Map()),
    tasks: people(db ? readTaskCreatorStarters(db, ids.taskIds ?? []) : new Map())
  }
}
