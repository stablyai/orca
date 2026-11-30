// How long the window stays on a teammate's workspace: until it leaves, or until their list is
// refused or ends on the paired stream that draws it (access removed, an older host).
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { isPersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewKeyOf } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  onSessionTabsStreamEnded,
  onSessionTabsStreamFrame,
  type SessionTabsStreamEnd
} from '../web-session-tabs-sync/subscriptions/session-tabs-stream-events'
import { noteTeammateWorkspaceShown } from './teammate-tab-changes'
import { endTeammateView } from './teammate-view-owner'

/** The teammate's workspace a stream on its view environment shows, if that is what it is. */
function shownView({ environmentId, worktreeId }: SessionTabsStreamEnd) {
  const view = teammateViewKeyOf(environmentId)
  return view && view === worktreeId ? view : null
}

export function useTeammateViewLifetime(): void {
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  useEffect(() => {
    const state = useAppStore.getState()
    if (!isPersonWorkspaceKey(activeWorktreeId) && state.teammateViewReturnTarget !== null) {
      state.setTeammateViewReturnTarget(null)
    }
  }, [activeWorktreeId])
  useEffect(() => {
    const stopEnds = onSessionTabsStreamEnded((end) => {
      const view = shownView(end)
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
    return () => {
      stopEnds()
      stopFrames()
    }
  }, [])
}
