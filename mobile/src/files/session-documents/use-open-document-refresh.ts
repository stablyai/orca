import { useEffect, useEffectEvent } from 'react'
import { focusManager } from '@tanstack/react-query'
import { sleep } from '#shared/timers/sleep'
import type { MobileSessionGroups } from '../../session/mobile-session-groups'
import type { MobileSessionTab } from '../../session/tabs/mobile-session-tabs'
import { gitEventNames } from '../../source-control/changes/mobile-git-status-query'
import { subscribeSharedClientEvents } from '../../transport/connection/shared-client-events'
import { keepMarkdownVisibleDuringRead } from './mobile-session-document-read-settlement'

// A rebase or an agent's commits can signal several times a second.
const READ_FLOOR_MS = 1_000

/** Reads the open file, note or Git diff again when it may have changed unseen, and a diff also when Git moves under the workspace. */
export function useOpenDocumentRefresh(
  scope: Pick<MobileSessionGroups, 'route' | 'connection' | 'documents'>,
  tab: MobileSessionTab | null,
  readers: Pick<MobileSessionGroups['documentReaders'], 'readFileTab' | 'readMarkdownTab'>
): void {
  const { worktreeId } = scope.route
  const { client } = scope.connection
  // A commit's diff never changes.
  const openTab =
    tab?.type === 'markdown' ||
    (tab?.type === 'file' &&
      (!tab.diffSource || tab.diffSource === 'staged' || tab.diffSource === 'unstaged'))
      ? tab
      : null
  const readTab = useEffectEvent(async () => {
    if (openTab?.type === 'markdown') {
      // A read would take the place of words not saved yet.
      if (keepMarkdownVisibleDuringRead(scope.documents.markdownDocsRef.current.get(openTab.id))) {
        await readers.readMarkdownTab(openTab)
      }
    } else if (openTab) {
      await readers.readFileTab(openTab)
    }
  })
  const openTabId = openTab?.id
  const showsDiff = openTab?.type === 'file' && openTab.diffSource !== undefined
  useEffect(() => {
    if (!client || openTabId === undefined) {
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
        await readTab()
        await sleep(READ_FLOOR_MS)
      }
      reading = false
    }
    // A stream that opens again missed what happened in between, even if it had failed before it was ready.
    let broke = false
    const stopEvents = subscribeSharedClientEvents(client, (event) => {
      if (event.type === 'end' || event.type === 'error') {
        broke = true
      } else if (event.type === 'ready' && (broke || 'replayed' in event)) {
        broke = false
        void refresh()
      } else if (
        showsDiff &&
        event.type === 'gitStatusChanged' &&
        gitEventNames(event, worktreeId)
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
  }, [client, openTabId, showsDiff, worktreeId])
}
