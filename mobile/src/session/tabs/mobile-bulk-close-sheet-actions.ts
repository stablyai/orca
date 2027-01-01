import { CopyX, X } from 'lucide-react-native'
import type { MarkdownDocState } from '../../files/session-documents/session-document-state'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { canBulkCloseTab, selectBulkCloseTabs } from './mobile-tab-close-selection'
import { desktopTabKey } from './mobile-session-tab-rows'
import { closeTabsAfterConfirmation } from '#shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { translate } from '../../i18n/mobile-i18n'

type BulkCloseSheetDeps = {
  sessionTabsRef: { readonly current: readonly MobileSessionTab[] }
  markdownDocsRef: { readonly current: ReadonlyMap<string, MarkdownDocState> }
  orphanedMarkdownTabIdsRef?: { readonly current: ReadonlySet<string> }
  keepsMarkdownDraft?: (tabId: string) => boolean | undefined
  activeSessionTabIdRef: { readonly current: string | null }
  switchSessionTab: (tab: MobileSessionTab) => void
  closeSessionTab: (tab: MobileSessionTab) => Promise<unknown>
  confirmBulkClose: (closing: readonly MobileSessionTab[]) => Promise<boolean>
}

export function createBulkCloseSheetActions(deps: BulkCloseSheetDeps) {
  const canCloseDocument = (tab: MobileSessionTab) => {
    if (tab.type !== 'markdown') {
      return true
    }
    if (deps.orphanedMarkdownTabIdsRef?.current.has(tab.id) || deps.keepsMarkdownDraft?.(tab.id)) {
      return false
    }
    // A phone edit can precede the host's dirty flag.
    const doc = deps.markdownDocsRef.current.get(tab.id)
    return !(doc?.status === 'ready' && doc.isDirty)
  }
  const selectClosable = (anchorTabId: string) =>
    selectBulkCloseTabs(deps.sessionTabsRef.current, anchorTabId).filter(canCloseDocument)

  const bulkClose = async (anchor: MobileSessionTab, named: readonly MobileSessionTab[]) => {
    const anchorKey = desktopTabKey(anchor)
    const activeTabId = deps.activeSessionTabIdRef.current
    const activeWasTargeted = activeTabId !== null && named.some((tab) => tab.id === activeTabId)
    // Why: activate the anchor before the per-tab close round-trips so the user
    // never sits on a dying tab or an empty pane while the loop runs.
    if (activeWasTargeted) {
      deps.switchSessionTab(anchor)
    }
    for (const tab of named) {
      // Why: a host snapshot can close, pin or dirty a confirmed tab while an earlier close is in flight.
      const target = deps.sessionTabsRef.current.find((candidate) => candidate.id === tab.id)
      if (target && canBulkCloseTab(target, anchorKey) && canCloseDocument(target)) {
        // Keep the confirmed terminal handle even if a replacement reused the tab id.
        await deps.closeSessionTab(tab)
      }
    }
  }

  return (anchorTabId: string | null | undefined): ActionSheetAction[] => {
    const anchor =
      anchorTabId == null
        ? undefined
        : deps.sessionTabsRef.current.find((candidate) => candidate.id === anchorTabId)
    if (!anchor || selectClosable(anchor.id).length === 0) {
      return []
    }
    return [
      {
        id: 'closeOtherTabs',
        label: translate('session.bulkCloseSheetActions.closeOtherTabs', 'Close other tabs'),
        icon: CopyX,
        destructive: true,
        // Why: the confirm is its own native Modal; wait for this sheet to unmount (#10331).
        closeBeforePress: true,
        onPress: () => {
          const named = selectClosable(anchor.id)
          void closeTabsAfterConfirmation(
            () => selectClosable(anchor.id).map((candidate) => candidate.id),
            () => deps.confirmBulkClose(named),
            (tabIds) => {
              const remaining = new Set(tabIds)
              void bulkClose(
                anchor,
                named.filter((tab) => remaining.has(tab.id))
              )
            }
          )
        }
      }
    ]
  }
}

export function createCloseWithBulkActions(
  closeSessionTab: (tab: MobileSessionTab) => Promise<unknown>,
  bulkActions: ReturnType<typeof createBulkCloseSheetActions>
) {
  /** `askToStop` opens the stop confirm, for a tab whose agent is not done. */
  return (target: MobileSessionTab, askToStop?: () => void): ActionSheetAction[] => [
    {
      id: 'close',
      label: translate('session.tabMenu.closeTab', 'Close tab'),
      icon: X,
      destructive: true,
      closeBeforePress: target.type === 'markdown' || askToStop !== undefined,
      onPress: askToStop ?? (() => void closeSessionTab(target))
    },
    ...bulkActions(target.id)
  ]
}
