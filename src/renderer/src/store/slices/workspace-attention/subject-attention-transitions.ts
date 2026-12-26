import type { StoredAgentAttentionUnread } from '@/attention/agent-attention-contract'
import type { AppState } from '../../types'
import {
  movePaneKeyedRecord,
  removePaneKeys
} from '../agent-status/pane-authority/agent-status-pane-keyed-records'
import { omitRecordKeys } from '../worktrees/teardown/record-key-omission'
import { paneKeyTabId } from './workspace-live-markers'

// Marker removals that ride inside another slice's `set()`. Unchanged records keep their
// reference. Removal never touches the workspace flag.

type MarkerRecord = Record<string, StoredAgentAttentionUnread>
type Markers = Pick<AppState, 'unreadTerminalTabs' | 'unreadAgentCompletionPanes'>
type PaneMarkers = Pick<Markers, 'unreadAgentCompletionPanes'>

function paneKeysOfTabs(record: MarkerRecord, tabIds: ReadonlySet<string>): Set<string> {
  return new Set(
    Object.keys(record).filter((paneKey) => {
      const tabId = paneKeyTabId(paneKey)
      return tabId !== null && tabIds.has(tabId)
    })
  )
}

/** Closed, slept or purged tabs drop every layer. A chat's pane markers sit under its conversation
 *  address, not its tab id, so chat callers name those pane tab parts separately. */
export function removeTabsAttention(
  s: Markers,
  tabIds: Iterable<string>,
  paneTabIds?: Iterable<string>
): Markers {
  const removed = new Set(tabIds)
  const paneTabs = paneTabIds === undefined ? removed : new Set(paneTabIds)
  return {
    unreadTerminalTabs: omitRecordKeys(s.unreadTerminalTabs, removed),
    unreadAgentCompletionPanes: removePaneKeys(
      s.unreadAgentCompletionPanes,
      paneKeysOfTabs(s.unreadAgentCompletionPanes, paneTabs)
    )
  }
}

/** Hibernated or retired panes drop their completion layer; the tab marker stays. */
export function removePanesAttention(s: Markers, paneKeys: ReadonlySet<string>): PaneMarkers {
  return {
    unreadAgentCompletionPanes: removePaneKeys(s.unreadAgentCompletionPanes, paneKeys)
  }
}

/** A pane authority moving to a new key carries its completion layer along. */
export function movePaneAttention(s: Markers, fromPaneKey: string, toPaneKey: string): PaneMarkers {
  return {
    unreadAgentCompletionPanes: movePaneKeyedRecord(
      s.unreadAgentCompletionPanes,
      fromPaneKey,
      toPaneKey
    )
  }
}
