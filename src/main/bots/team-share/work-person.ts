// Whose work a chat or a worker is: the one host-side answer every reader of it uses (an agent's status,
// the Chats person filter). A chat is its acts-for stamp (a Home, whose Home it is); a worker is the
// stamp (`starter_person`) on the Dispatch that started its Run, whatever chat it sits under. Only an
// absent legacy stamp is the owner's: a chat for several people, or a starter Orca cannot name, is no
// one's, and a removed teammate's work stays theirs.
import { actsForOwner, soleTeammateOfActsFor } from '../../../shared/bots/bot-acts-for'
import { sameBotHome, type BotHomeOf } from '../../../shared/bots/bot-home-of'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import {
  readDispatchStarters,
  readTaskCreatorStarters
} from '../../runtime/orchestration/db/dispatch-context/dispatch-starters'
import {
  readBotConversationActsForMany,
  type BotConversationActsForSources
} from '../bot-conversation-acts-for'

export type WorkPerson = BotHomeOf | 'no-one'

/** A chat's person, by its stamp; `whoseHome` when it is someone's Home. */
export function chatWorkPerson(
  recorded: Pick<BotConversationActsFor, 'actsFor'> | undefined,
  whoseHome?: BotHomeOf
): WorkPerson {
  if (whoseHome) {
    return whoseHome
  }
  if (!recorded || actsForOwner(recorded.actsFor)) {
    return 'owner'
  }
  const teammate = soleTeammateOfActsFor(recorded.actsFor)
  return teammate ? { accountId: teammate } : 'no-one'
}

/** A Run's person, by its Dispatch's `starter_person`; null is a Dispatch from before stamping. */
export function runWorkPerson(starterPerson: string | null): WorkPerson {
  if (starterPerson === null || starterPerson === 'owner') {
    return 'owner'
  }
  const accountId = starterPerson.startsWith('account:')
    ? starterPerson.slice('account:'.length)
    : ''
  return accountId ? { accountId } : 'no-one'
}

/** Whether work is `reader`'s own. */
export function isWorkOf(person: WorkPerson, reader: BotHomeOf): boolean {
  return person !== 'no-one' && sameBotHome(person, reader)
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
  const db = sources.getOrchestrationDb()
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
    dispatches: people(readDispatchStarters(db, ids.dispatchIds ?? [])),
    tasks: people(readTaskCreatorStarters(db, ids.taskIds ?? []))
  }
}
