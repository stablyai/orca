import { useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { ActivityTerminalPortalTarget } from '../activity/terminal-portal/activity-terminal-portal'
import { resolveChatSplitTab } from './chat-split-reference'
import { useChatSplitStore, chatSplitAnchorId } from './chat-split-state'
import { focusChatSplitPane } from './chat-split-activation'

let anchors: ReadonlyMap<string, HTMLElement> = new Map()
const subscribers = new Set<() => void>()
const snapshotAnchors = (): ReadonlyMap<string, HTMLElement> => anchors
const subscribe = (callback: () => void): (() => void) => {
  subscribers.add(callback)
  return () => {
    subscribers.delete(callback)
  }
}

export function registerChatSplitTerminalAnchor(id: string, element: HTMLElement): () => void {
  anchors = new Map(anchors).set(id, element)
  for (const callback of subscribers) {
    callback()
  }
  return () => {
    if (anchors.get(id) !== element) {
      return
    }
    const next = new Map(anchors)
    next.delete(id)
    anchors = next
    for (const callback of subscribers) {
      callback()
    }
  }
}

export function useChatSplitTerminalTargets(enabled: boolean): ActivityTerminalPortalTarget[] {
  const split = useChatSplitStore((state) => state.snapshot)
  const elements = useSyncExternalStore(subscribe, snapshotAnchors, snapshotAnchors)
  const selectTerminals = useMemo(() => {
    let previous: readonly (string | null)[] = []
    return (state: AppState): readonly (string | null)[] => {
      const next = split.panes.map(({ reference }) => {
        const tab = reference && resolveChatSplitTab(state, reference)
        if (tab?.contentType !== 'terminal') {
          return null
        }
        return tab.entityId
      })
      if (next.length !== previous.length || next.some((key, index) => key !== previous[index])) {
        previous = next
      }
      return previous
    }
  }, [split.panes])
  const paneKeys = useAppStore(selectTerminals)
  const focusHandlers = useMemo(
    () => new Map(split.panes.map((pane) => [pane.id, () => focusChatSplitPane(pane.id)])),
    [split.panes]
  )
  return useMemo(() => {
    if (!enabled || !split.enabled) {
      return []
    }
    return split.panes.flatMap((pane, index) => {
      const target = elements.get(pane.id)
      const paneKey = paneKeys[index]
      if (!target || !pane.reference || !paneKey) {
        return []
      }
      return [
        {
          slotId: chatSplitAnchorId(pane.id),
          requestToken: pane.id,
          target,
          worktreeId: pane.reference.worktreeId,
          tabId: pane.reference.sessionId,
          paneKey: null,
          active:
            split.focusedPane === pane.id &&
            (!split.maximizedPane || split.maximizedPane === pane.id),
          anchor: {
            groupId: chatSplitAnchorId(pane.id),
            visible: !split.maximizedPane || split.maximizedPane === pane.id,
            onFocus: focusHandlers.get(pane.id)!
          }
        }
      ]
    })
  }, [enabled, split, elements, paneKeys, focusHandlers])
}
