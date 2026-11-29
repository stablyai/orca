import { openBotGroup } from '@/lib/bot-group-catalog'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import type {
  KeybindingActionId,
  KeybindingOverrides
} from '../../../../../../shared/keybindings/types'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getActiveSidebarWorkspaceId } from '../../../../../../shared/workspace/identity/workspace-scope'
import { readBotSidebarCycleRows } from '@/components/bots/bot-sidebar-cycle-entries'
import {
  cancelBotSidebarCycleRowScroll,
  scrollBotSidebarCycleRowIntoView
} from '@/components/bots/bot-sidebar-cycle-reveal'
import { readSidebarRevealTarget } from '../../sidebar-reveal-target-state'
import type {
  LastActiveCycleWorkspace,
  LastActiveSectionWorkspaces,
  SidebarCycleScope,
  SidebarCycleSection
} from './worktree-keyboard-cycle'
import type { RenderedWorkspaceRow } from './worktree-sidebar-row-preference'

export type SidebarCycleShortcutMatch = {
  action: KeybindingActionId
  direction: 'up' | 'down'
  scope: SidebarCycleScope
}

const SIDEBAR_CYCLE_SHORTCUTS: readonly SidebarCycleShortcutMatch[] = [
  { action: 'worktree.navigateUp', direction: 'up', scope: 'section' },
  { action: 'worktree.navigateDown', direction: 'down', scope: 'section' },
  { action: 'worktree.navigateUpAll', direction: 'up', scope: 'all' },
  { action: 'worktree.navigateDownAll', direction: 'down', scope: 'all' }
]

export function matchSidebarCycleShortcut(
  event: KeyboardEvent,
  platform: NodeJS.Platform,
  keybindings: KeybindingOverrides
): SidebarCycleShortcutMatch | null {
  for (const candidate of SIDEBAR_CYCLE_SHORTCUTS) {
    if (keybindingMatchesAction(candidate.action, event, platform, keybindings)) {
      return candidate
    }
  }
  return null
}

let cycleActivationEpoch = 0
const lastActiveBySection: LastActiveSectionWorkspaces = {}

/** The section a cycled row activated from, while that workspace stays open. */
let cycledRowSection: {
  worktreeId: string
  executionHostId: ExecutionHostId | null
  section: SidebarCycleSection
} | null = null

function sameCycleHost(a: ExecutionHostId | null, b: ExecutionHostId | null): boolean {
  // An activation that names no host owns the local one.
  return (a ?? LOCAL_EXECUTION_HOST_ID) === (b ?? LOCAL_EXECUTION_HOST_ID)
}

/** Record the section a row was activated from, so a duplicate listed in both sections keeps cycling there. */
export function recordCycledRowSection(
  row: Pick<RenderedWorkspaceRow, 'worktree' | 'repo' | 'section'>
): void {
  const section: SidebarCycleSection = row.section === 'bots' ? 'bots' : 'projects'
  const executionHostId = getWorktreeExecutionHostId(row.worktree, row.repo)
  cycledRowSection = {
    worktreeId: row.worktree.id,
    executionHostId,
    section
  }
  recordLastActiveSectionWorkspace(section, { worktreeId: row.worktree.id, executionHostId })
}

/** Forget the recorded section, e.g. when a pointer input picks a row in Projects. */
export function clearCycledRowSection(): void {
  cycledRowSection = null
}

/** Forget the recorded section when a pointer down lands inside the Projects sidebar list. */
export function clearCycledRowSectionOnProjectsClick(event: PointerEvent): void {
  if (event.target instanceof Element && event.target.closest('[data-worktree-sidebar]')) {
    clearCycledRowSection()
  }
}

/** Drop the recorded section if the active workspace changed externally without cycling. */
export function syncCycledRowSection(current: {
  worktreeId: string | null
  executionHostId: ExecutionHostId | null
}): void {
  if (readCycledRowSection(current) === null) {
    cycledRowSection = null
  }
}

/** The recorded section while it still names the open workspace, else null. */
export function readCycledRowSection(current: {
  worktreeId: string | null
  executionHostId: ExecutionHostId | null
}): SidebarCycleSection | null {
  const selection = cycledRowSection
  return selection !== null &&
    selection.worktreeId === current.worktreeId &&
    sameCycleHost(selection.executionHostId, current.executionHostId)
    ? selection.section
    : null
}

export function readActiveSidebarCycleSection(): SidebarCycleSection | null {
  // A worker listed in both Bots and Projects (Hide bot workspaces off) keeps the section cycling chose.
  const remembered = readCycledRowSection(readCurrentSidebarWorkspace())
  if (remembered !== null) {
    return remembered
  }
  const section = readSidebarRevealTarget().section
  return section === 'bots' || section === 'projects' ? section : null
}

export function recordLastActiveSectionWorkspace(
  section: SidebarCycleSection | null,
  workspace: LastActiveCycleWorkspace
): void {
  if (section) {
    lastActiveBySection[section] = workspace
  }
}

export function readLastActiveSectionWorkspaces(): LastActiveSectionWorkspaces {
  return { ...lastActiveBySection }
}

type PendingBotGroupOrigin = {
  worktreeId: string | null
  executionHostId: ExecutionHostId | null
  activeView: AppState['activeView']
  activeWorkspaceKey: AppState['activeWorkspaceKey']
  worktreeNavHistory: AppState['worktreeNavHistory']
  worktreeNavHistoryIndex: AppState['worktreeNavHistoryIndex']
}

type PendingBotGroupCycleTarget = {
  epoch: number
  row: RenderedWorkspaceRow
  origin: PendingBotGroupOrigin
}

let pendingBotGroupCycleTarget: PendingBotGroupCycleTarget | null = null

function readPendingBotGroupOrigin(): PendingBotGroupOrigin {
  const state = useAppStore.getState()
  return {
    ...readCurrentSidebarWorkspace(),
    activeView: state.activeView,
    activeWorkspaceKey: state.activeWorkspaceKey,
    worktreeNavHistory: state.worktreeNavHistory,
    worktreeNavHistoryIndex: state.worktreeNavHistoryIndex
  }
}

function matchesPendingBotGroupOrigin(origin: PendingBotGroupOrigin): boolean {
  const state = useAppStore.getState()
  const current = readCurrentSidebarWorkspace()
  return (
    origin.worktreeId === current.worktreeId &&
    origin.executionHostId === current.executionHostId &&
    origin.activeView === state.activeView &&
    origin.activeWorkspaceKey === state.activeWorkspaceKey &&
    origin.worktreeNavHistory === state.worktreeNavHistory &&
    origin.worktreeNavHistoryIndex === state.worktreeNavHistoryIndex
  )
}

export function readPendingBotGroupCycleRow(): RenderedWorkspaceRow | null {
  if (!pendingBotGroupCycleTarget) {
    return null
  }
  if (!matchesPendingBotGroupOrigin(pendingBotGroupCycleTarget.origin)) {
    pendingBotGroupCycleTarget = null
    return null
  }
  return pendingBotGroupCycleTarget.row
}

export function clearPendingBotGroupCycleRow(): void {
  pendingBotGroupCycleTarget = null
}

/** Supersede any in-flight BotGroup open so a newer held-key preview cannot be overwritten. */
export function cancelPendingBotGroupActivation(): void {
  if (pendingBotGroupCycleTarget !== null) {
    cycleActivationEpoch += 1
    pendingBotGroupCycleTarget = null
  }
}

export function readCurrentSidebarWorkspace(): {
  worktreeId: string | null
  executionHostId: ExecutionHostId | null
} {
  const state = useAppStore.getState()
  return {
    worktreeId:
      state.activeView === 'tasks' || state.activeView === 'activity'
        ? null
        : getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId),
    executionHostId: state.activeWorkspaceExecutionHostId
  }
}

export function readGlobalSidebarCycleOptions() {
  const state = useAppStore.getState()
  return {
    botsRows: readBotSidebarCycleRows(state.collapsedGroups, getIndexedRepoMap(state.repos)),
    projectsFirst: state.sidebarProjectsFirst,
    projectsCollapsed:
      state.settings?.botsEnabled !== false &&
      state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY),
    activeSection: readActiveSidebarCycleSection()
  }
}

export function activateAndRevealCycledRow(row: RenderedWorkspaceRow): void {
  const epoch = ++cycleActivationEpoch
  const targetExecutionHostId = getWorktreeExecutionHostId(row.worktree, row.repo)
  recordCycledRowSection(row)
  recordLastActiveSectionWorkspace(row.section === 'bots' ? 'bots' : 'projects', {
    worktreeId: row.worktree.id,
    executionHostId: targetExecutionHostId
  })
  if (row.botGroup) {
    pendingBotGroupCycleTarget = {
      epoch,
      row,
      origin: readPendingBotGroupOrigin()
    }
    void openBotGroup(row.botGroup, {
      shouldActivate: () => epoch === cycleActivationEpoch,
      onActivated: () => requestScrollToCurrentWorkspaceReveal({ highlight: false })
    })
      .catch(console.error)
      .finally(() => {
        if (pendingBotGroupCycleTarget?.epoch === epoch) {
          pendingBotGroupCycleTarget = null
        }
      })
    return
  }
  pendingBotGroupCycleTarget = null
  const executionHostId = getWorktreeExecutionHostId(row.worktree, row.repo)
  void activateWorktreeFromSidebar(row.worktree.id, executionHostId, {
    revealInSidebar: false
  })
  if (row.section === 'bots') {
    // Reveal the Bots row itself; with Hide bot workspaces off the Projects twin must not win.
    scrollBotSidebarCycleRowIntoView(row)
    return
  }
  cancelBotSidebarCycleRowScroll()
  useAppStore.getState().revealWorktreeInSidebar(row.worktree.id, {
    behavior: 'auto',
    executionHostId,
    rowKey: row.rowKey
  })
}

/** A held cycle key scrolls its pending row into view without activating it. */
export function revealCycledRowPreview(
  row: RenderedWorkspaceRow,
  executionHostId: ExecutionHostId
): void {
  cancelPendingBotGroupActivation()
  if (row.section === 'bots') {
    scrollBotSidebarCycleRowIntoView(row)
    return
  }
  cancelBotSidebarCycleRowScroll()
  useAppStore.getState().revealWorktreeInSidebar(row.worktree.id, {
    behavior: 'auto',
    executionHostId,
    rowKey: row.rowKey
  })
}
