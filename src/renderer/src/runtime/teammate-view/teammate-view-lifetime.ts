// How long the window stays on a teammate's workspace: until it leaves, until their list is
// refused on the paired stream that draws it (access removed, an older host), or until sharing is
// off for this account. A stream that only ended resubscribes, and is refused then if access is gone.
import { useEffect } from 'react'
import { refreshBots, subscribeToBotChanges } from '@/lib/bot-catalog'
import { readBots } from '@/lib/bot-catalog-snapshot'
import { sayChatNotTheirs } from '@/lib/bot-link-open-feedback'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isPersonWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { resolveWorkspaceAgent } from '#shared/bots/work/workspace-agent-resolution'
import { teammateViewKeyOf } from '#shared/workspace/identity/teammate-view-owner-name'
import {
  onSessionTabsStreamFrame,
  onSessionTabsStreamRefused,
  type SessionTabsStreamWorkspace
} from '../web-session-tabs-sync/subscriptions/session-tabs-stream-events'
import { noteTeammateWorkspaceShown } from './teammate-tab-changes'
import { endTeammateView } from './teammate-view-owner'
import {
  readTeamSharingOffered,
  subscribeSharedBotHosts
} from '../hosts/shared-bot-hosts/shared-bot-host-catalog'

/** The teammate's workspace a stream on its view environment shows, if that is what it is. */
function shownView({ environmentId, worktreeId }: SessionTabsStreamWorkspace) {
  const view = teammateViewKeyOf(environmentId)
  return view && view === worktreeId ? view : null
}

/** A host refuses the view before or after its bots say the new level. */
const LEVEL_KNOWN_WITHIN_MS = 30_000

/** Why the view closed by itself, once the host's new answer says it is the person's level. */
function sayIfNowMember(view: string): void {
  const say = (): void => {
    const bot = resolveWorkspaceAgent(readBots(), view)?.agent
    if (bot?.shareViewer?.role === 'member') {
      stop()
      sayChatNotTheirs(bot)
    }
  }
  const unsubscribe = subscribeToBotChanges(say)
  const timer = setTimeout(unsubscribe, LEVEL_KNOWN_WITHIN_MS)
  const stop = (): void => {
    clearTimeout(timer)
    unsubscribe()
  }
  void refreshBots()
  say()
}

export function useTeammateViewLifetime(): void {
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  useEffect(() => {
    const state = useAppStore.getState()
    if (!isPersonWorkspaceKey(activeWorktreeId) && state.teammateViewReturnTarget !== null) {
      state.setTeammateViewReturnTarget(null)
    }
  }, [activeWorktreeId])
  useEffect(() => {
    const stopRefusals = onSessionTabsStreamRefused((refused) => {
      const view = shownView(refused)
      if (view) {
        endTeammateView(view, 'list-gone', () => sayIfNowMember(view))
      }
    })
    // What shows in their workspace is seen, whether or not the People panel is open to watch.
    const stopFrames = onSessionTabsStreamFrame((frame) => {
      const view = shownView(frame)
      if (view) {
        noteTeammateWorkspaceShown(view, frame.tabIds)
      }
    })
    const stopSharing = subscribeSharedBotHosts(() => {
      const active = useAppStore.getState().activeWorktreeId
      // Leaves only a view: endTeammateView keeps any other workspace.
      if (!readTeamSharingOffered() && active) {
        endTeammateView(active, 'list-gone')
      }
    })
    return () => {
      stopRefusals()
      stopFrames()
      stopSharing()
    }
  }, [])
}
