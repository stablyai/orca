import { CopyX, X } from 'lucide-react-native'
import type { MarkdownDocState } from '../../files/session-documents/session-document-state'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { selectBulkCloseTabs } from './mobile-tab-close-selection'
import { countMobileSessionDesktopTabs } from './mobile-session-tab-rows'
import { closeTabsAfterConfirmation } from '../../../../src/shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'
import { translate } from '../../i18n/mobile-i18n'

type BulkCloseSheetDeps = {
  sessionTabsRef: { readonly current: readonly MobileSessionTab[] }
  markdownDocs: ReadonlyMap<string, MarkdownDocState>
  orphanedMarkdownTabIdsRef?: { readonly current: ReadonlySet<string> }
  activeSessionTabIdRef: { readonly current: string | null }
  switchSessionTab: (tab: MobileSessionTab) => void
  closeSessionTab: (tab: MobileSessionTab) => Promise<unknown>
  confirmBulkClose: (count: number) => Promise<boolean>
}

// Pass tab ids so long-press sheets share bulk-close orchestration without retaining full tabs.
export function createBulkCloseSheetActions(deps: BulkCloseSheetDeps) {
  const selectClosable = (anchorTabId: string) =>
    selectBulkCloseTabs(deps.sessionTabsRef.current, anchorTabId).filter((candidate) => {
      if (candidate.type !== 'markdown') {
        return true
      }
      if (deps.orphanedMarkdownTabIdsRef?.current.has(candidate.id)) {
        return false
      }
      // Why: the tab list's isDirty can lag behind a phone draft; the local
      // markdown doc state is the authority on unsaved edits.
      const doc = deps.markdownDocs.get(candidate.id)
      return !(doc?.status === 'ready' && doc.isDirty)
    })

  const bulkClose = async (anchor: MobileSessionTab, tabIds: readonly string[]) => {
    const activeTabId = deps.activeSessionTabIdRef.current
    const activeWasTargeted = activeTabId !== null && tabIds.includes(activeTabId)
    // Why: activate the anchor before the per-tab close round-trips so the user
    // never sits on a dying tab or an empty pane while the loop runs.
    if (activeWasTargeted) {
      deps.switchSessionTab(anchor)
    }
    for (const tabId of tabIds) {
      // Why: a host snapshot can close, pin or dirty a confirmed tab while an earlier close is in flight.
      const target = selectClosable(anchor.id).find((candidate) => candidate.id === tabId)
      if (target) {
        await deps.closeSessionTab(target)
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
          void closeTabsAfterConfirmation(
            () => selectClosable(anchor.id).map((candidate) => candidate.id),
            // A split counts once, as the bar and the sheet count it.
            () =>
              deps.confirmBulkClose(
                countMobileSessionDesktopTabs(selectClosable(anchor.id).map((tab) => ({ tab })))
              ),
            (tabIds) => void bulkClose(anchor, tabIds)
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
  return (target: MobileSessionTab): ActionSheetAction[] => [
    {
      id: 'close',
      label: translate('session.tabMenu.closeTab', 'Close tab'),
      icon: X,
      destructive: true,
      closeBeforePress: target.type === 'markdown',
      onPress: () => void closeSessionTab(target)
    },
    ...bulkActions(target.id)
  ]
}
