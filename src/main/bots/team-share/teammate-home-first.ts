// A teammate's own list in their agent's Home is never first read empty: before any of their calls
// reads or writes a tab list, their Home Chat is opened into it, selected, as `bots.chat.open` makes it.
import { botHomeOpenable } from '../../../shared/bots/bot-home-of'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { tabListOfPty } from '../../runtime/session-tabs/person/person-workspace-target'
import { runtimeBotChats } from '../bot-chat-session'
import { showBotSessionTab } from '../bot-session-tab-show'
import { teammateTabListKey, type TabTeammate } from './teammate-rules'

// One open per list and share at a time; a failed one is not retried on every call of that share's.
const opening = new WeakMap<OrcaRuntimeService, Map<string, Promise<void>>>()

/** Resolves once the teammate's own list has held a tab, opening their Home into it if it never has.
 *  Never rejects: a Home that cannot open leaves the list as it is. */
export function teammateHomeFirst(
  runtime: OrcaRuntimeService,
  teammate: TabTeammate
): Promise<void> {
  const bot = runtime.bots.list().find((entry) => entry.id === teammate.botId)
  const of = { accountId: teammate.accountId }
  if (!bot || !botHomeOpenable(bot, of)) {
    return Promise.resolve()
  }
  const list = tabListOfPty({
    worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
    holder: teammateTabListKey(teammate)
  })
  if (runtime.teammateListHeldTabs(list)) {
    return Promise.resolve()
  }
  const share = bot.shares?.find(
    (entry) => entry.kind === 'account' && entry.accountId === teammate.accountId
  )
  const key = `${list}\0${share?.shareId ?? ''}`
  const byList = opening.get(runtime) ?? new Map<string, Promise<void>>()
  opening.set(runtime, byList)
  const pending = byList.get(key)
  if (pending) {
    return pending
  }
  const opened = Promise.resolve()
    .then(() => runtime.bots.assertEnabled())
    .then(() =>
      runtimeBotChats(runtime).withChat(teammate.botId, of, async (sessionId) => {
        // A reveal of theirs may have filed a tab meanwhile; theirs then stands.
        if (!runtime.teammateListHeldTabs(list)) {
          await showBotSessionTab(runtime, bot, sessionId)
        }
      })
    )
    .then(
      () => {
        byList.delete(key)
      },
      (error: unknown) => console.warn('[team-share] could not open a teammate’s Home first', error)
    )
  byList.set(key, opened)
  return opened
}
