// Whose work a chat or a worker is: the one host-side answer every reader of it uses (an agent's status,
// the Chats person filter, a worker's starter). A chat is a teammate's when its acts-for stamp names
// that one teammate alone (`soleTeammateOfActsFor`; a Home, whose Home it is), or when their request
// made it for them and someone else (`requestSender`); a worker is the stamp (`starter_person`) on
// the Dispatch that started its Run, whatever chat it sits under. Everything else (connector
// members, unknown askers, several people, unnamed starters, legacy) runs in the owner's workspace
// and is his. A removed teammate's work stays theirs.
import { sameBotHome, type BotHomeOf } from '../../../shared/bots/bot-home-of'
import {
  readDispatchStarters,
  readTaskCreatorStarters
} from '../../runtime/orchestration/db/dispatch-context/dispatch-starters'
import {
  readBotConversationActsForMany,
  type BotConversationActsForSources
} from '../bot-conversation-acts-for'
import { chatWorkPerson, type WorkPerson } from './chat-work-person'

export { chatWorkPerson, type WorkPerson }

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
  const db = sources.getExistingOrchestrationDb()
  const chats = ids.chats ?? []
  const stamps = readBotConversationActsForMany(
    sources,
    chats.filter((chat) => !chat.whoseHome).map((chat) => chat.chatId)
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
