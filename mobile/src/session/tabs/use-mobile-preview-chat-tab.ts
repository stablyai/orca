import { useCallback, useLayoutEffect, useRef, type MutableRefObject } from 'react'
import type { MobileSessionTabApplicationScope } from './mobile-session-tab-application-scope'
import type { MobileSessionTab } from './mobile-session-tabs'
import { pendingSelectionTabId } from './pending-session-selection'
import {
  reconcilePreviewChatTab,
  withoutPreviewChatTab,
  type PreviewChatTab
} from './preview-chat-tab'

/** Manages phone-local preview state for a tabless background run without publishing a desktop tab. */
export function useMobilePreviewChatTab(
  hostId: string,
  worktreeId: string,
  scopeRef: MutableRefObject<MobileSessionTabApplicationScope>
) {
  const previewChatTabRef = useRef<PreviewChatTab | null>(null)
  const previewChatTabIdRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    previewChatTabRef.current = null
    previewChatTabIdRef.current = null
  }, [hostId, worktreeId])

  const openPreviewChatTab = useCallback(
    (tab: PreviewChatTab): PreviewChatTab => {
      const s = scopeRef.current
      const previousId = previewChatTabIdRef.current
      const existingHostTab = s.tabState.sessionTabsRef.current.find(
        (candidate): candidate is PreviewChatTab =>
          candidate.type === 'agent-session' &&
          candidate.sessionId === tab.sessionId &&
          candidate.id !== previousId
      )
      if (existingHostTab) {
        previewChatTabRef.current = null
        previewChatTabIdRef.current = null
        const nextTabs = withoutPreviewChatTab(s.tabState.sessionTabsRef.current, previousId)
        if (nextTabs.length !== s.tabState.sessionTabsRef.current.length) {
          s.tabState.sessionTabsRef.current = nextTabs
          s.tabState.setSessionTabs(nextTabs)
        }
        return existingHostTab
      }
      const preview: PreviewChatTab = { ...tab, isActive: false }
      previewChatTabRef.current = preview
      previewChatTabIdRef.current = preview.id
      const base = withoutPreviewChatTab(s.tabState.sessionTabsRef.current, previousId)
      const nextTabs = [...base, preview]
      s.tabState.sessionTabsRef.current = nextTabs
      s.tabState.setSessionTabs(nextTabs)
      return preview
    },
    [scopeRef]
  )

  const clearPreviewChatTab = useCallback(
    (tabId?: string) => {
      const currentId = previewChatTabIdRef.current
      if (!currentId || (tabId !== undefined && tabId !== currentId)) {
        return
      }
      previewChatTabRef.current = null
      previewChatTabIdRef.current = null
      const s = scopeRef.current
      const nextTabs = withoutPreviewChatTab(s.tabState.sessionTabsRef.current, currentId)
      if (nextTabs.length !== s.tabState.sessionTabsRef.current.length) {
        s.tabState.sessionTabsRef.current = nextTabs
        s.tabState.setSessionTabs(nextTabs)
      }
    },
    [scopeRef]
  )

  const applyPreviewChatTab = useCallback(
    (
      hostTabs: MobileSessionTab[],
      followsHost: boolean,
      listedHostTabs: readonly MobileSessionTab[]
    ): MobileSessionTab[] => {
      const s = scopeRef.current
      const previousPreviewId = previewChatTabIdRef.current
      const reconciled = reconcilePreviewChatTab({
        preview: previewChatTabRef.current,
        hostTabs,
        listedHostTabs,
        followsHost,
        activeTabId: s.tabState.activeSessionTabIdRef.current,
        selectedTabId: s.tabState.selectedSessionTabIdRef.current,
        pendingTabId: pendingSelectionTabId(s.selection.pendingSelectionRef.current)
      })
      previewChatTabRef.current = reconciled.preview
      previewChatTabIdRef.current = reconciled.preview?.id ?? null
      if (reconciled.migratedTabId && previousPreviewId) {
        if (s.tabState.selectedSessionTabIdRef.current === previousPreviewId) {
          s.tabState.selectedSessionTabIdRef.current = reconciled.migratedTabId
        }
        if (pendingSelectionTabId(s.selection.pendingSelectionRef.current) === previousPreviewId) {
          s.selection.pendingSelectionRef.current = {
            kind: 'tab',
            tabId: reconciled.migratedTabId
          }
        }
      }
      return reconciled.tabs
    },
    [scopeRef]
  )

  return {
    previewChatTabIdRef,
    openPreviewChatTab,
    clearPreviewChatTab,
    applyPreviewChatTab
  }
}
