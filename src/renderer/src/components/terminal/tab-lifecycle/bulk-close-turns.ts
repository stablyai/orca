import { useAppStore } from '@/store'
import { closeTabsAfterConfirmation } from '#shared/workspace-layout/tab-groups/bulk-tab-close-confirmation'

type BulkCloseResult = { declined: boolean; handledTabIds: ReadonlySet<string> }
type PendingBulkClose = { tabIds: ReadonlySet<string>; result: Promise<BulkCloseResult> }

const pendingCloses = new Set<PendingBulkClose>()

/** Selections name a tab by its own id or its content's id, so overlap needs one spelling. */
function createTabIdResolver(worktreeId: string): (id: string) => string {
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []
  const idByEntity = new Map(tabs.map((tab) => [tab.entityId, tab.id]))
  const ids = new Set(tabs.map((tab) => tab.id))
  return (id) => (ids.has(id) ? id : (idByEntity.get(id) ?? id))
}

/**
 * A bulk close sharing tabs with an earlier unfinished one waits for it, so no tab is asked about twice.
 * Repeating the same close does nothing, and cancelling the earlier question also cancels the waiting one.
 */
export async function closeTabsInTurn(
  worktreeId: string,
  selectTabIds: () => string[],
  confirm: (selectTabIds: () => string[]) => Promise<boolean>,
  closeTabs: (tabIds: string[]) => void
): Promise<void> {
  const resolveTabId = createTabIdResolver(worktreeId)
  const requested = new Set(selectTabIds().map(resolveTabId))
  const earlier = [...pendingCloses].filter((close) => !close.tabIds.isDisjointFrom(requested))
  if (
    requested.size === 0 ||
    earlier.some((close) => close.tabIds.symmetricDifference(requested).size === 0)
  ) {
    return
  }
  const { promise, resolve } = Promise.withResolvers<BulkCloseResult>()
  const pending: PendingBulkClose = { tabIds: requested, result: promise }
  pendingCloses.add(pending)
  let declined = false
  const handledTabIds = new Set<string>()
  try {
    const results = await Promise.all(earlier.map((close) => close.result))
    if (results.some((result) => result.declined)) {
      return
    }
    const selectUnhandledTabIds = (): string[] =>
      selectTabIds().filter((id) => {
        const tabId = resolveTabId(id)
        return requested.has(tabId) && !results.some((result) => result.handledTabIds.has(tabId))
      })
    await closeTabsAfterConfirmation(
      selectUnhandledTabIds,
      async () => {
        const confirmed = await confirm(selectUnhandledTabIds)
        declined = !confirmed
        return confirmed
      },
      (tabIds) => {
        for (const id of tabIds) {
          handledTabIds.add(resolveTabId(id))
        }
        closeTabs(tabIds)
      }
    )
  } finally {
    pendingCloses.delete(pending)
    resolve({ declined, handledTabIds })
  }
}
