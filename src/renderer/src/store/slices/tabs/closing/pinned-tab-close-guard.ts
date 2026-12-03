import { useAppStore } from '@/store'
import {
  applyPlainShellDisambiguation,
  disambiguatePlainShellTabTitles,
  resolveUnifiedTabLabel
} from '../../../../../../shared/workspace-layout/tab-groups/tab-title-resolution'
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
      const disambiguated = disambiguatePlainShellTabTitles(
        worktreeTerminalTabs,
        generatedTitlesEnabled
      ).get(terminalTab.id)
      return applyPlainShellDisambiguation(
        {
          ...terminalTab,
          title: tab.label || terminalTab.title,
          customTitle: tab.customLabel ?? terminalTab.customTitle,
          quickCommandLabel: tab.quickCommandLabel ?? terminalTab.quickCommandLabel,
          aiVaultTitle: tab.aiVaultTitle ?? terminalTab.aiVaultTitle,
          generatedTitle: tab.generatedLabel ?? terminalTab.generatedTitle
        },
        generatedTitlesEnabled,
        disambiguated,
        tab.label
      )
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

/** Centralize close confirmation across keyboard/native/menu/CLI paths: unsent browser notes always ask; pins ask unless turned off. */
export function guardPinnedTabClose(params: {
  isPinned: boolean
  tabLabel: string
  onClose: () => void
  onCancel?: () => void
  /** The tab holds browser notes the user has not sent; closing discards them. */
  unsentNotes?: boolean
}): (() => void) | undefined {
  const { isPinned, tabLabel, onClose, onCancel, unsentNotes } = params
  const state = useAppStore.getState()
  if (!unsentNotes && (!isPinned || !shouldConfirmPinnedTabClose(state))) {
    onClose()
    return undefined
  }

  const request = {
    tabLabel,
    onConfirm: onClose,
    ...(onCancel ? { onCancel } : {}),
    ...(unsentNotes ? { unsentNotes: true as const } : {})
  }
  state.requestPinnedTabCloseConfirm(request)
  return () => state.cancelPinnedTabCloseRequest(request)
}
