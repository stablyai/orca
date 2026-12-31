import { useEffect, useEffectEvent } from 'react'
import { focusManager } from '@tanstack/react-query'
import { sleep } from '#shared/timers/sleep'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { gitEventNames } from '../../source-control/changes/mobile-git-status-query'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'

// A rebase or an agent's commits can signal several times a second.
const READ_FLOOR_MS = 1_000

/** Reads the open Git diff again when Git moves under the workspace, or may have while no event could say so. */
export function useOpenDiffRefresh(
  scope: Pick<MobileSessionGroups, 'route' | 'connection'>,
  tab: MobileSessionTab | null,
  readFileTab: MobileSessionGroups['documentReaders']['readFileTab']
): void {
  const { worktreeId } = scope.route
  const { client } = scope.connection
  const diffTab =
    tab?.type === 'file' && (tab.diffSource === 'staged' || tab.diffSource === 'unstaged')
      ? tab
      : null
  const readDiff = useEffectEvent(async () => {
    if (diffTab) {
      await readFileTab(diffTab)
    }
  })
  const diffTabId = diffTab?.id
  useEffect(() => {
    if (!client || diffTabId === undefined) {
      return undefined
    }
    let open = true
    let reading = false
    let moved = false
    // One read at a time: a newer one drops the answer of the one before it.
    const refresh = async () => {
      moved = true
      if (reading) {
        return
      }
      reading = true
      while (moved && open && focusManager.isFocused()) {
        moved = false
        await readDiff()
        await sleep(READ_FLOOR_MS)
      }
      reading = false
    }
    const stopEvents = subscribeSharedClientEvents(client, (event) => {
      if (
        event.type === 'gitStatusChanged'
          ? gitEventNames(event, worktreeId)
          : // A stream that opened again missed what happened in between.
            event.type === 'ready' && 'replayed' in event
      ) {
        void refresh()
      }
    })
    const stopFocus = focusManager.subscribe((focused) => {
      if (focused) {
        void refresh()
      }
    })
    return () => {
      open = false
      stopEvents()
      stopFocus()
    }
  }, [client, diffTabId, worktreeId])
}
