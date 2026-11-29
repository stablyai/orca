// Scrolls a cycled Bots row into view without activating it: the Bots section's own row, not the
// Projects twin a worker also lists while Hide bot workspaces is off.
import { useAppStore } from '@/store'
import { BOTS_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { botWorkerLineRowKey } from '../../../../shared/sidebar-list/sidebar-reveal-target'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { revealElementInScrollContainer } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-reveal'
import type { RenderedWorkspaceRow } from '@/components/sidebar/worktree-list/navigation/worktree-sidebar-row-preference'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'

const SEEK_DEADLINE_MS = 500

// One scroll at a time: a newer step supersedes the previous row's pending seek.
let scrollRequest = 0

/** Supersede any pending Bots row scroll retries, e.g. when a newer cycle step lands in Projects. */
export function cancelBotSidebarCycleRowScroll(): void {
  scrollRequest += 1
}

function escapeAttribute(value: string): string {
  return typeof CSS !== 'undefined' && CSS.escape
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&')
}

/** The row's card inside the Bots list: a worker line by its host identity, else its entry's card. */
function findCycleRowElement(
  list: HTMLElement,
  row: RenderedWorkspaceRow,
  allowEntryFallback: boolean
): { entryMounted: boolean; element: HTMLElement | null } {
  const entryScope = row.botsEntryKey
    ? list.querySelector<HTMLElement>(
        `[data-bot-sidebar-entry="${escapeAttribute(row.botsEntryKey)}"]`
      )
    : null
  if (row.botsEntryKey && !entryScope) {
    return { entryMounted: false, element: null }
  }
  const scope = entryScope ?? list
  const identity = getWorktreeHostIdentity(row.worktree)
  const line = scope.querySelector<HTMLElement>(
    `[data-bot-sidebar-line="${escapeAttribute(identity)}"] [data-worktree-card-surface]`
  )
  if (line) {
    return { entryMounted: true, element: line }
  }
  if (row.rowKey === botWorkerLineRowKey(identity) && !allowEntryFallback) {
    return { entryMounted: true, element: null }
  }
  return {
    entryMounted: true,
    element: row.botsEntryKey
      ? scope.querySelector<HTMLElement>('[data-worktree-card-surface]')
      : null
  }
}

/** Scrolls the Bots row one cycle step landed on into view; a virtualized-away entry is sought first. */
export function scrollBotSidebarCycleRowIntoView(row: RenderedWorkspaceRow): void {
  if (typeof document === 'undefined' || row.section !== 'bots') {
    return
  }
  const list = document.querySelector<HTMLElement>('[data-bot-sidebar-list]')
  if (!list) {
    return
  }
  const store = useAppStore.getState()
  if (store.collapsedGroups.has(BOTS_GROUP_KEY)) {
    store.toggleCollapsedGroup(BOTS_GROUP_KEY)
  }
  const request = ++scrollRequest
  const deadline = performance.now() + SEEK_DEADLINE_MS
  const step = (): void => {
    if (request !== scrollRequest) {
      return
    }
    const timedOut = performance.now() >= deadline
    const { entryMounted, element } = findCycleRowElement(list, row, timedOut)
    if (element) {
      revealElementInScrollContainer(list, element, 'auto')
      return
    }
    // The entry may render off-screen: jump the virtualizer to it, then look again next frame.
    if (!entryMounted && row.botsEntryKey) {
      botSidebarVirtualScrollers.get(list)?.(row.botsEntryKey)
    }
    if (!timedOut) {
      requestAnimationFrame(step)
    }
  }
  requestAnimationFrame(step)
}
