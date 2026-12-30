import { QueryClient } from '@tanstack/react-query'
import {
  createHostQueryPersistence,
  persistedHostQueryKey
} from '../../query/host-query-persistence'
import {
  chatTranscriptStoreKey,
  storedTabChatTranscriptIdentity
} from '../../session/native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import { activeSessionTabOf } from '../../session/tabs/active-session-tab'
import { sessionTabsFamily, sessionTabsKey } from '../../session/tabs/mobile-session-last-tabs'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import {
  loadDefaultSessionView,
  readSessionViewOverridesPreference
} from '../../storage/session-view-preferences'
import { botHomeWorktreeId, type HostBot } from '../core/host-bots-read'
import { keptServerBotStore } from '../hosts/kept-server-bot-store'
import type { BotHomePlace } from './use-open-bot-home'

async function opensAsChat(
  hostId: string,
  worktreeId: string,
  tab: MobileSessionTab
): Promise<boolean> {
  if (tab.type === 'agent-session') {
    return true
  }
  const [{ overrides, loaded }, defaultView] = await Promise.all([
    readSessionViewOverridesPreference(hostId, worktreeId),
    loadDefaultSessionView()
  ])
  return loaded && (overrides.get(tab.id) ?? defaultView) === 'chat'
}

/** Whether the phone holds the chat a bot's Home opens on while its computer is away, picked as the session
 *  page picks it (use-mobile-session-stored-chat-tab). */
export async function holdsStoredBotHomeChat(place: BotHomePlace, bot: HostBot): Promise<boolean> {
  const hostId = place.pairedHostId
  const worktreeId = botHomeWorktreeId(bot)
  const store = await keptServerBotStore().catch(() => null)
  const stripKey = sessionTabsKey(hostId, place.executionHost, worktreeId)
  const persistedStrip = persistedHostQueryKey(sessionTabsFamily, stripKey)
  if (!store || !persistedStrip) {
    return false
  }
  // Not Home's own client: it would keep answering with this strip, or its absence, after a page stores a newer one.
  const queryClient = new QueryClient()
  const persistence = createHostQueryPersistence(queryClient, {
    hostId,
    read: (keys) => store.read(hostId, 'cache', keys),
    write: () => Promise.resolve({ written: false })
  })
  await persistence.restore([persistedStrip])
  const tab = activeSessionTabOf(queryClient.getQueryData<MobileSessionTab[]>(stripKey) ?? [])
  persistence.stop()
  queryClient.clear()
  // The page can't check a transcript's readability while the computer is away, so it assumes not.
  const identity = tab && storedTabChatTranscriptIdentity(hostId, worktreeId, tab, false)
  if (!identity || !(await opensAsChat(hostId, worktreeId, tab))) {
    return false
  }
  const read = await store.read(hostId, 'cache', [chatTranscriptStoreKey(identity)])
  return read.status === 'ok' && read.values[0] != null
}
