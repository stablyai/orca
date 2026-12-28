import { CopyX, X } from 'lucide-react-native'
import type { MarkdownDocState } from '../../files/session-documents/session-document-state'
import type { MobileSessionTab } from './mobile-session-tabs'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { wouldStopAgent } from './mobile-session-tab-stop'
import { canBulkCloseTab, selectBulkCloseTabs } from './mobile-tab-close-selection'
import { countMobileSessionDesktopTabs, desktopTabKey } from './mobile-session-tab-rows'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { translate } from '../../i18n/mobile-i18n'

type BulkCloseSheetDeps = {
  sessionTabsRef: { readonly current: readonly MobileSessionTab[] }
  markdownDocsRef: { readonly current: ReadonlyMap<string, MarkdownDocState> }
  orphanedMarkdownTabIdsRef?: { readonly current: ReadonlySet<string> }
  activeSessionTabIdRef: { readonly current: string | null }
  switchSessionTab: (tab: MobileSessionTab) => void
  closeSessionTab: (tab: MobileSessionTab, confirmedStop: boolean) => Promise<unknown>
  matching?: MobileSessionGroups['closeActions']['matching']
  confirmBulkClose: (count: number) => Promise<boolean>
}

export function createBulkCloseSheetActions(deps: BulkCloseSheetDeps) {
  const canCloseDocument = (tab: MobileSessionTab) => {
    if (tab.type !== 'markdown') {
      return true
    }
    if (deps.orphanedMarkdownTabIdsRef?.current.has(tab.id)) {
      return false
    }
    // A phone edit can precede the host's dirty flag.
    const doc = deps.markdownDocsRef.current.get(tab.id)
    return !(doc?.status === 'ready' && doc.isDirty)
  }
  const selectClosable = (anchorTabId: string) =>
    selectBulkCloseTabs(deps.sessionTabsRef.current, anchorTabId).filter(canCloseDocument)

  type Group = { stop: boolean; blocked: boolean }
  const bulkClose = async (
    anchor: MobileSessionTab,
    tabs: readonly { tab: MobileSessionTab; group: Group }[]
  ) => {
    const anchorKey = desktopTabKey(anchor)
    const activeTabId = deps.activeSessionTabIdRef.current
    const activeWasTargeted = tabs.some(({ tab }) => tab.id === activeTabId)
    // Why: activate the anchor before the per-tab close round-trips so the user
    // never sits on a dying tab or an empty pane while the loop runs.
    if (activeWasTargeted) {
      deps.switchSessionTab(anchor)
    }
    for (const { tab, group } of tabs) {
      if (group.blocked) {
        continue
      }
      // Why: a host snapshot can close, pin or dirty a confirmed tab while an earlier close is in flight.
      const target = deps.sessionTabsRef.current.find((candidate) => candidate.id === tab.id)
      if (target && canBulkCloseTab(target, anchorKey) && canCloseDocument(target)) {
        group.blocked = (await deps.closeSessionTab(tab, group.stop)) === false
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
        onPress: async () => {
          const { matching } = deps
          const groups = new Map<string, Group>()
          let rows = selectClosable(anchor.id).map((tab) => {
            const key = desktopTabKey(tab)
            const group = groups.get(key) ?? { stop: false, blocked: false }
            group.stop ||= tab.type === 'terminal' && wouldStopAgent(tab)
            groups.set(key, group)
            return { tab, group }
          })
          let supported = matching?.hostMatches
          if (matching && supported === undefined && rows.some((row) => row.group.stop)) {
            const answer = await matching.checkHost([anchor, ...rows.map((row) => row.tab)])
            if (answer === null || deps.activeSessionTabIdRef.current !== anchor.id) {
              return
            }
            supported = answer
            const live = new Map(selectClosable(anchor.id).map((tab) => [tab.id, tab]))
            rows = rows.filter((row) => live.has(row.tab.id))
            for (const { tab, group } of rows) {
              const current = live.get(tab.id)
              group.stop ||= current?.type === 'terminal' && wouldStopAgent(current)
            }
          }
          for (const { tab, group } of rows) {
            group.blocked ||= group.stop && (!supported || !matching?.stopTarget(tab))
          }
          const named = rows.filter((row) => !row.group.blocked)
          const count = countMobileSessionDesktopTabs(named)
          if (count && !(await deps.confirmBulkClose(count))) {
            return
          }
          if (named.length !== rows.length) {
            matching?.unavailable(supported === false)
          }
          const eligible = new Set(selectClosable(anchor.id).map((tab) => tab.id))
          const closing = named.filter((row) => eligible.has(row.tab.id))
          await bulkClose(anchor, closing)
        }
      }
    ]
  }
}

export function createCloseWithBulkActions(
  closeSessionTab: (tab: MobileSessionTab) => Promise<unknown>,
  bulkActions: ReturnType<typeof createBulkCloseSheetActions>
) {
  return (target: MobileSessionTab, confirm?: () => void): ActionSheetAction[] => [
    {
      id: 'close',
      label: translate('session.tabMenu.closeTab', 'Close tab'),
      icon: X,
      destructive: true,
      closeBeforePress: target.type === 'markdown' || !!confirm,
      onPress: confirm ?? (() => void closeSessionTab(target))
    },
    ...bulkActions(target.id)
  ]
}
