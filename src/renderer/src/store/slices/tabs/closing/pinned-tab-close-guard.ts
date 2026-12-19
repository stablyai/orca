import { useAppStore } from '@/store'
import { resolveUnifiedTabLabel } from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
import { resolveTerminalDisplayLabel } from '../../../../../../shared/workspace-layout/tab-groups/terminal-display-label'
import { readStructuredChatTabName } from '@/runtime/native-chat/naming/structured-chat-tab-name'
import type { AppState } from '../../../types'

export function resolvePinnedTabLabel(
  state: AppState,
  worktreeId: string,
  visibleId: string
): string {
  const tab = (state.unifiedTabsByWorktree?.[worktreeId] ?? []).find(
    (candidate) => candidate.id === visibleId || candidate.entityId === visibleId
  )
  if (tab?.contentType === 'agent-session') {
    return readStructuredChatTabName(tab, state)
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

/** Opt-in prompt for ordinary tabs; off by default so plain closes stay instant (#14817). */
export function shouldConfirmUnpinnedTabClose(state: AppState): boolean {
  return state.settings?.confirmCloseUnpinnedTab === true
}

/** Centralize close confirmation across keyboard/native/menu/CLI paths: unsent browser notes always ask; pins ask unless turned off. */
export function guardPinnedTabClose(params: {
  isPinned: boolean
  tabLabel: string
  onClose: () => void
  onCancel?: () => void
  /** The tab holds browser notes the user has not sent; closing discards them. */
  unsentNotes?: boolean
  /** A user's own close of an unpinned tab, which asks when the unpinned prompt is turned on. */
  interactiveUnpinned?: boolean
  /** The terminal tab being closed, so its prompt is withdrawn if the tab exits first. */
  terminalTab?: { worktreeId: string; tabId: string }
}): (() => void) | undefined {
  const { isPinned, tabLabel, onClose, onCancel, unsentNotes, interactiveUnpinned, terminalTab } =
    params
  const state = useAppStore.getState()
  const asksUnpinned =
    !isPinned && interactiveUnpinned === true && shouldConfirmUnpinnedTabClose(state)
  if (!unsentNotes && !asksUnpinned && (!isPinned || !shouldConfirmPinnedTabClose(state))) {
    onClose()
    return undefined
  }

  const request = {
    tabLabel,
    onConfirm: onClose,
    ...(onCancel ? { onCancel } : {}),
    ...(terminalTab ? { terminalTab } : {}),
    ...(unsentNotes
      ? { unsentNotes: true as const }
      : asksUnpinned
        ? { unpinned: true as const }
        : {})
  }
  state.requestPinnedTabCloseConfirm(request)
  return () => state.cancelPinnedTabCloseRequest(request)
}
