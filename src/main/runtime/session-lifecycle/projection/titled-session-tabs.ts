import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { TEAMMATE_HOMES_SESSION_PARTITION } from '#shared/workspace-session/teammate-homes-session-partition'
import type {
  RuntimeMobileSessionTabsResult,
  RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import { BOT_HOME_NAME, ownerHomeName } from '#shared/bots/chats/bot-home-of'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { hostOwnerName } from '../../../bots/team-share/bot-share-scoped-view'
import { botHomeSessionId } from '../../session-tabs/chat/bot-home-snapshot'
import { readerOfTabList } from '../../session-tabs/person/person-workspace-target'
import {
  structuredConversationForked,
  titleStructuredConversationTabs
} from '../../session-tabs/chat/structured-conversation-tab-title'
import {
  structuredConversationTabNamer,
  type SavedTabs
} from '../../session-tabs/chat/structured-conversation-tab-namer'
import type { RuntimeMobileSessionProjectionHost } from './runtime-mobile-session-projection-contract'
import { projectTabsWithBotHomePins } from './bot-home-pinned-projection'
import { withTeammateTabListChangedAt } from '../../../persistence/loading-store/workspace-sessions/teammate-tab-list-stamp'

/** Chat tabs titled for the list's reader (`readerOfTabList`), and their Home pinned: the host's
 *  list (the owner's), or a teammate's own (theirs, its chats named as their Home). */
export function titledSessionTabs(
  store: RuntimeStore | null,
  snapshot: RuntimeMobileSessionTabsSnapshot,
  savedTabs: SavedTabs,
  getProjectionHost: () => RuntimeMobileSessionProjectionHost
): RuntimeMobileSessionTabsResult {
  const { home, reader: of } = readerOfTabList(snapshot.worktree)
  const namer = structuredConversationTabNamer(home, savedTabs)
  // On a teammate's list the owner's Home goes by the owner's name, unless renamed.
  const ownersHome = of === 'owner' ? null : botHomeSessionId(store, home)
  // On the owner's own list the bot's Home goes by the bot's name, unless renamed: phones read
  // these titles without the bot around them, where every bot's Home reads bare "Home".
  const botsHome = of === 'owner' ? botHomeSessionId(store, home) : null
  const homeBot = botsHome !== null ? botOfHomeWorkspace(store?.getBots?.() ?? [], home) : null
  const named = (sessionId: string): string | null => {
    const name = namer(sessionId)
    if (name !== BOT_HOME_NAME) {
      return name
    }
    if (sessionId === ownersHome) {
      return ownerHomeName(hostOwnerName())
    }
    return sessionId === botsHome && homeBot ? homeBot.name : name
  }
  const titled = titleStructuredConversationTabs(snapshot, named, structuredConversationForked)
  const pinned = projectTabsWithBotHomePins(store, titled, getProjectionHost(), {
    home,
    of
  })
  return withTeammateTabListChangedAt(
    pinned,
    store?.getWorkspaceSession?.(TEAMMATE_HOMES_SESSION_PARTITION)
  )
}
