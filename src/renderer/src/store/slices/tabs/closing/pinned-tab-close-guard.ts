import { useAppStore } from '@/store'
import { resolveUnifiedTabLabel } from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { resolveTerminalDisplayLabel } from '../../../../../../shared/workspace-layout/tab-groups/terminal-display-label'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import { readLiveTabLabel } from '@/store/keyed-subscriptions/live-tab-title-store'
import type { AppState } from '../../../types'

export function resolvePinnedTabLabel(
  state: AppState,
  worktreeId: string,
  visibleId: string
): string {
  const savedTab = (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
    (candidate) => candidate.id === visibleId || candidate.entityId === visibleId
  )
  if (savedTab?.contentType === 'agent-session') {
    return readStructuredChatTabName(savedTab, state)
  }
  const tab = savedTab && {
    ...savedTab,
    label: readLiveTabLabel(savedTab.id, savedTab.label)
  }
  const generatedTitlesEnabled = state.settings?.tabAutoGenerateTitle === true
  if (tab?.contentType === 'terminal') {
    const worktreeTerminalTabs = state.tabsByWorktree?.[worktreeId] ?? []
    const terminalTab = worktreeTerminalTabs.find((candidate) => candidate.id === tab.entityId)
    if (terminalTab) {
      return resolveTerminalDisplayLabel({
        tab,
        worktreeTerminalTabs,
        terminalTab,
        generatedTitlesEnabled,
        fallback: tab.label
      })
    }
  }
  return resolveUnifiedTabLabel(tab, generatedTitlesEnabled)
}

/** Check unified id/entityId pin state before running-process confirmation. */
export function isUnifiedTabPinned(state: AppState, worktreeId: string, tabId: string): boolean {
  return (state.unifiedTabsByWorktree?.[worktreeId] ?? []).some(
    (tab) => (tab.id === tabId || tab.entityId === tabId) && tab.isPinned === true
  )
}

/** Only enabled pin prompts may supersede process confirmation; disabled pin settings must not swallow other warnings (#10142). */
export function shouldConfirmPinnedTabClose(state: AppState): boolean {
  return state.settings?.confirmClosePinnedTab ?? true
}

/** Centralize close confirmation across keyboard/native/menu/CLI paths: unsent browser notes and mandatory worktree chat pins always ask; other pins ask unless turned off. */
export function guardPinnedTabClose(params: {
  isPinned: boolean
  tabLabel: string
  onClose: () => void
  onCancel?: () => void
  /** The tab holds browser notes the user has not sent; closing discards them. */
  unsentNotes?: boolean
  /** Always require confirmation regardless of `confirmClosePinnedTab` and hide "Don't ask again". */
  requireConfirm?: boolean
}): (() => void) | undefined {
  const { isPinned, tabLabel, onClose, onCancel, unsentNotes, requireConfirm } = params
  const state = useAppStore.getState()
  if (!unsentNotes && !requireConfirm && (!isPinned || !shouldConfirmPinnedTabClose(state))) {
    onClose()
    return undefined
  }

  const request = {
    tabLabel,
    onConfirm: onClose,
    ...(onCancel ? { onCancel } : {}),
    ...(unsentNotes ? { unsentNotes: true as const } : {}),
    ...(requireConfirm ? { hideDontAskAgain: true as const } : {})
  }
  state.requestPinnedTabCloseConfirm(request)
  return () => state.cancelPinnedTabCloseRequest(request)
}
