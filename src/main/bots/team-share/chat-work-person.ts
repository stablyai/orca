// Whose work a chat is, from its acts-for and list-holder stamp: the one teammate it acts for alone,
// or the teammate whose request made a chat that acts for someone else too; else the owner.
import { soleTeammateOfActsFor } from '../../../shared/bots/access/bot-acts-for'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import { isTeammateTabList, tabListTeammate } from './teammate-rules'

export type WorkPerson = BotHomeOf

/** A chat's person, by its stamp; `whoseHome` when it is someone's Home. */
export function chatWorkPerson(
  recorded: Pick<BotConversationActsFor, 'actsFor' | 'listHolder'> | undefined,
  whoseHome?: BotHomeOf
): WorkPerson {
  if (whoseHome) {
    return whoseHome
  }
  const teammate = recorded
    ? (soleTeammateOfActsFor(recorded.actsFor) ?? requestSender(recorded))
    : null
  return teammate ? { accountId: teammate } : 'owner'
}

/** The teammate whose request made a chat that acts for someone else too: the holder of its list,
 *  when it acts for them. A chat made in a list by someone it does not act for stays its maker's. */
function requestSender(
  recorded: Pick<BotConversationActsFor, 'actsFor' | 'listHolder'>
): string | null {
  const holder = recorded.listHolder
  const accountId = holder && isTeammateTabList(holder) ? tabListTeammate(holder).accountId : null
  return accountId &&
    recorded.actsFor.some(
      (asker) => asker.kind === 'person' && asker.source === 'orca' && asker.userId === accountId
    )
    ? accountId
    : null
}
