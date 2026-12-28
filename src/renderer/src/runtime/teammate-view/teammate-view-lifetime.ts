// How long the window stays on a teammate's workspace: until it leaves, until their list is
// refused on the paired stream that draws it (access removed, an older host), or until sharing is
// off for this account. A stream that only ended resubscribes, and is refused then if access is gone.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { holdPairedTeammateView } from './paired-teammate-view-holds'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewKeyOf } from '../../../../shared/workspace/identity/teammate-view-owner-name'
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

export function useTeammateViewLifetime(): void {
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  useEffect(() => {
    const state = useAppStore.getState()
    if (!isPersonWorkspaceKey(activeWorktreeId) && state.teammateViewReturnTarget !== null) {
      state.setTeammateViewReturnTarget(null)
    }
  }, [activeWorktreeId])
  useEffect(() => {
    if (typeof window === 'undefined' || !window.api?.runtimeEnvironments?.releaseTeammateView) {
      return
    }
    let active = useAppStore.getState().activeWorktreeId
    let release = holdPairedTeammateView(active)
    const stopSelection = subscribeAppStoreKeys(['activeWorktreeId'], () => {
      const next = useAppStore.getState().activeWorktreeId
      if (active !== next) {
        release?.()
        active = next
        release = holdPairedTeammateView(next)
      }
    })
    return () => {
      stopSelection()
      release?.()
    }
  }, [])
  useEffect(() => {
    const stopRefusals = onSessionTabsStreamRefused((refused) => {
      const view = shownView(refused)
      if (view) {
        endTeammateView(view, 'list-gone')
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
