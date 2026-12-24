// Send opens under proposed tab IDs used by emulator attach; surface only after main’s frame draws the tab.

import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { openContentTabThroughLayoutOwner } from '@/runtime/workspace-layout/intents/layout-owner-content-tab-open'
import {
  afterPendingTab,
  isPendingTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState } from '@/store/types'
import { noteDesktopCreatedServerTab } from '../../../store/workspace-layout/frames/desktop-created-server-tabs'
import type { OpenedTabFolder } from '@/components/tab-bar/folders/opened-tab-folder'

export type SimulatorTabOpen = {
  worktreeId: string
  label: string
  /** The group the tab joins, or the group a new split goes beside. */
  groupId: string
  splitDirection?: 'right' | 'down'
  tabFolder?: OpenedTabFolder
  /** Runs once main's frame drew the tab. */
  surface: (tabId: string) => void
  /** Today's draw under the proposed id, for a twin main may route to a paired server. */
  drawHere: (tabId: string) => string | null
}

/** A worktree's simulator tab main is still opening: one emulator tab per worktree. */
const opening = new Map<string, string>()

export function openingSimulatorTabId(worktreeId: string): string | undefined {
  const tabId = opening.get(worktreeId)
  return tabId && isPendingTab(tabId) ? tabId : undefined
}

/** The proposed tab id, or null when main is not asked and the caller draws as today. */
export function openSimulatorTabThroughLayoutOwner(
  state: AppState,
  open: SimulatorTabOpen
): string | null {
  const tabId = createBrowserUuid()
  const placement = open.splitDirection
    ? {
        groupId: createBrowserUuid(),
        split: { besideGroupId: open.groupId, direction: open.splitDirection }
      }
    : { groupId: open.groupId }
  const sent = openContentTabThroughLayoutOwner(state, {
    worktreeId: open.worktreeId,
    entityId: tabId,
    command: { type: 'openSimulatorTab', tabId, ...placement },
    tabFolder: open.tabFolder,
    facts: { label: open.label },
    shown: open.surface,
    drawHere: () => open.drawHere(tabId)
  })
  if (!sent) {
    return null
  }
  opening.set(open.worktreeId, tabId)
  afterPendingTab(tabId, () => {
    if (opening.get(open.worktreeId) === tabId) {
      opening.delete(open.worktreeId)
    }
  })
  return tabId
}

/** A simulator tab this desktop drew in that server's workspace: its frames keep it (L273). */
export function noteSimulatorTabCreatedHere(
  environmentId: string,
  worktreeId: string,
  tabId: string
): void {
  // L290 deletes this: post-flip, the host runs the simulator and streams it (#6701).
  noteDesktopCreatedServerTab(environmentId, worktreeId, tabId)
}
