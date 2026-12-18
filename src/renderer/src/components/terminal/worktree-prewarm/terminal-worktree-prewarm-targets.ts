import { sleepingAgentRecordIndex } from '@/store/terminals/sleep/sleeping-agent-record-index'
import { getSleepingRecordTabId } from '@/lib/agent-session/resume/sleeping-agent-wake-requests'
import '../../terminal-pane/parking/output-watchers/terminal-parked-tab-watchers'
import { parkedTerminalTabCoverage } from '../../terminal-pane/parking/output-watchers/parked-terminal-tab-coverage'
import { BACKGROUND_WORKTREE_MEASURE_WINDOW_MS } from '../workspace-mounting/background-terminal-worktree-visibility'
import type { TerminalPrewarmStage } from './terminal-worktree-prewarm'
import type { AppState } from '@/store/types'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

export function selectRevealTerminalTabIds(state: AppState, worktreeId: string): Set<string> {
  const revealTabIds = new Set<string>()
  const unifiedTabById = new Map(
    (state.unifiedTabsByWorktree[worktreeId] ?? []).map((tab) => [tab.id, tab])
  )
  for (const group of state.groupsByWorktree[worktreeId] ?? []) {
    const tab = group.activeTabId ? unifiedTabById.get(group.activeTabId) : undefined
    if (tab?.contentType === 'terminal') {
      revealTabIds.add(tab.entityId)
    }
  }
  const rememberedTabId = state.activeTabIdByWorktree[worktreeId]
  if (revealTabIds.size === 0 && rememberedTabId) {
    revealTabIds.add(rememberedTabId)
  }
  return revealTabIds
}

export function selectSleepingTabIds(state: AppState, worktreeId: string): Set<string> {
  const tabIds = new Set<string>()
  for (const record of sleepingAgentRecordIndex
    .entries(state.sleepingAgentSessionsByPaneKey, worktreeId)
    .map(([, record]) => record)) {
    const tabId = record.worktreeId === worktreeId ? getSleepingRecordTabId(record) : null
    if (tabId) {
      tabIds.add(tabId)
    }
  }
  return tabIds
}

// Each stage waits for an idle slot after the previous commit; the timeout keeps it ready before a typical press.
function scheduleTerminalPrewarmStage(callback: () => void): () => void {
  if (typeof requestIdleCallback !== 'function') {
    const timer = setTimeout(callback, 16)
    return () => clearTimeout(timer)
  }
  const handle = requestIdleCallback(callback, { timeout: 60 })
  return () => cancelIdleCallback(handle)
}

export function scheduleTerminalPrewarm(
  initial: 'mount' | 'layout',
  measure: (stage: TerminalPrewarmStage) => void,
  finish: () => void
): () => void {
  let cancel: (() => void) | null
  const warm = (): void => {
    // Keep the registration callback through scrollback hydration, bounded even if no manager mounts.
    let cancelIdle: (() => void) | undefined
    const complete = (): void => {
      if (cancel) {
        cancel()
        cancel = null
        finish()
      }
    }
    const timer = setTimeout(complete, BACKGROUND_WORKTREE_MEASURE_WINDOW_MS)
    cancel = () => {
      clearTimeout(timer)
      cancelIdle?.()
    }
    measure({
      onFocusedReady(stillReady) {
        if (!cancel) {
          return
        }
        cancelIdle?.()
        cancelIdle = scheduleTerminalPrewarmStage(() => {
          // A later sibling can start a lazy attach after a DOM-only focus was ready.
          if (stillReady()) {
            complete()
          }
        })
      }
    })
  }
  const layout = (): void => {
    measure('layout')
    cancel = scheduleTerminalPrewarmStage(warm)
  }
  if (initial === 'mount') {
    measure('mount')
    cancel = scheduleTerminalPrewarmStage(layout)
  } else {
    layout()
  }
  return () => {
    cancel?.()
    cancel = null
  }
}

export function resolveReattachPtyIds(tab: TerminalTab, state: AppState): string[] {
  return parkedTerminalTabCoverage(tab.worktreeId, tab, state).panes.flatMap((pane) =>
    pane.ptyId ? [pane.ptyId] : []
  )
}
