import {
  capturedTerminalWorkspacesForPtyIds,
  capturedTerminalWorkspacesForEnvironmentIds,
  capturedPanesByTabId,
  parkedWatchersByTabId,
  retireParkedTerminalTab
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import type { AppState } from '../../types'
import type { RuntimeStatuses } from '../../slices/runtime-status/views/runtime-status-owner'
import { readRecordChanges } from '@/store/record-transitions/keyed-record-change-reads'
import { readTabRowChanges } from '@/store/record-transitions/keyed-tab-row-changes'
import {
  sameTerminalParkingTab,
  sameTerminalParkingTitleSlots,
  sameTerminalParkingAssignmentChanges
} from './terminal-parking-input-equality'
import { sleepingAgentRecordIndex } from '../sleep/sleeping-agent-record-index'
import {
  getTerminalTabOwnerWorktreeIds,
  getTerminalTabOwnerWorktreeId,
  getTerminalTabOwners
} from '../ownership/terminal-tab-owner-index'
import { runtimeEnvironmentSupportsTerminalParking } from '@/store/terminals/parking/paired-runtime-parking-capabilities'
import {
  invalidateTerminalParkingInputs,
  retireTerminalParkingInputs
} from '@/components/terminal-pane/parking/terminal-parking-input-events'
import {
  replacePtyMembership,
  tabIdsOfEnvironment,
  tabIdsOfPty
} from './terminal-parking-pty-membership'
import {
  captureTerminalParkingInputs,
  sameTerminalParkingInputs,
  SEAM_PARKING_TAB_FIELDS,
  SEAM_PARKING_WORKSPACE_FIELDS,
  type TerminalParkingInputs
} from './terminal-parking-input-fields'

let accepted: TerminalParkingInputs | null = null
let acceptedStatuses: RuntimeStatuses | null = null

function diffUnknownParkingRecordKeys(
  previous: Readonly<Record<string, unknown>>,
  next: Readonly<Record<string, unknown>>
): Iterable<string> {
  const changes = readRecordChanges(next, previous)
  return changes?.kind === 'addressed'
    ? changes.keys
    : changes === null
      ? []
      : [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(
          (key) =>
            previous[key] !== next[key] || Object.hasOwn(previous, key) !== Object.hasOwn(next, key)
        )
}

function resyncTerminalParkingWorkspaceIds(tabsByWorktree: AppState['tabsByWorktree']): string[] {
  return Object.keys(tabsByWorktree)
}

type AcceptedInputs = TerminalParkingInputs | null

/** Keys to compare; every key when nothing was accepted yet. */
const changedParkingKeys = (
  before: Readonly<Record<string, unknown>> | undefined,
  after: Readonly<Record<string, unknown>>
): Iterable<string> => (before ? diffUnknownParkingRecordKeys(before, after) : Object.keys(after))

/** Dirties each workspace whose parking-relevant tabs changed, and collects those tabs. */
function markTabBucketChanges(
  previous: AcceptedInputs,
  state: AppState,
  dirty: Set<string>,
  changedTabs: Set<string>
): void {
  if (previous?.tabsByWorktree === state.tabsByWorktree) {
    return
  }
  const worktreeIds = previous
    ? diffUnknownParkingRecordKeys(previous.tabsByWorktree, state.tabsByWorktree)
    : resyncTerminalParkingWorkspaceIds(state.tabsByWorktree)
  for (const id of worktreeIds) {
    if (previous?.tabsByWorktree[id] === state.tabsByWorktree[id]) {
      continue
    }
    const before = previous?.tabsByWorktree[id] ?? []
    const after = state.tabsByWorktree[id] ?? []
    if (
      before.length === after.length &&
      after.every((tab, index) => sameTerminalParkingTab(before[index], tab))
    ) {
      continue
    }
    dirty.add(id)
    for (const tab of [...before, ...after]) {
      changedTabs.add(tab.id)
    }
  }
}

function markWorkspaceFieldChanges(
  previous: AcceptedInputs,
  state: AppState,
  dirty: Set<string>
): void {
  for (const field of SEAM_PARKING_WORKSPACE_FIELDS) {
    const before = previous?.[field]
    const after = state[field]
    if (before === after) {
      continue
    }
    for (const id of changedParkingKeys(before, after)) {
      if (before?.[id] !== after[id]) {
        dirty.add(id)
      }
    }
  }
}

function markUnifiedTabChanges(
  previous: AcceptedInputs,
  state: AppState,
  dirty: Set<string>
): void {
  const before = previous?.unifiedTabsByWorktree
  const after = state.unifiedTabsByWorktree
  if (before === after) {
    return
  }
  const rows = before ? readTabRowChanges(after, before) : 'unknown'
  const addressed = rows === 'unknown' ? undefined : rows?.keys()
  for (const id of addressed ?? changedParkingKeys(before, after)) {
    if (
      !dirty.has(id) &&
      before?.[id] !== after[id] &&
      !sameTerminalParkingAssignmentChanges(
        before?.[id] ?? [],
        after[id] ?? [],
        state.groupsByWorktree[id] ?? [],
        rows === 'unknown' ? 'unknown' : (rows?.get(id)?.values() ?? [])
      )
    ) {
      dirty.add(id)
    }
  }
}

function collectTabFieldChanges(
  previous: AcceptedInputs,
  state: AppState,
  changedTabs: Set<string>
): void {
  for (const field of SEAM_PARKING_TAB_FIELDS) {
    const before = previous?.[field]
    const after = state[field]
    if (before === after) {
      continue
    }
    for (const tabId of changedParkingKeys(before, after)) {
      if (before?.[tabId] === after[tabId]) {
        continue
      }
      const onlyTitleTextChanged =
        field === 'runtimePaneTitlesByTabId' &&
        sameTerminalParkingTitleSlots(
          previous?.runtimePaneTitlesByTabId[tabId],
          state.runtimePaneTitlesByTabId[tabId]
        )
      if (!onlyTitleTextChanged) {
        changedTabs.add(tabId)
      }
    }
  }
}

function markSleepingAgentChanges(
  previous: AcceptedInputs,
  state: AppState,
  dirty: Set<string>,
  changedTabs: Set<string>
): void {
  if (previous?.sleepingAgentSessionsByPaneKey === state.sleepingAgentSessionsByPaneKey) {
    return
  }
  const changed = sleepingAgentRecordIndex.acceptTransition(
    previous?.sleepingAgentSessionsByPaneKey ?? null,
    state.sleepingAgentSessionsByPaneKey
  )
  for (const id of changed.worktreeIds) {
    dirty.add(id)
  }
  for (const tabId of changed.tabIds) {
    changedTabs.add(tabId)
  }
}

/** Dirties the workspaces of each server that gained or lost terminal parking. */
function markRuntimeSupportChanges(
  previousStatuses: RuntimeStatuses | null,
  statuses: RuntimeStatuses,
  owners: ReturnType<typeof getTerminalTabOwners>,
  dirty: Set<string>
): void {
  if (previousStatuses === statuses) {
    return
  }
  const changes = previousStatuses ? readRecordChanges(statuses, previousStatuses) : null
  const environmentIds =
    changes?.kind === 'addressed'
      ? changes.keys
      : new Set([...(previousStatuses?.keys() ?? []), ...statuses.keys()])
  for (const environmentId of environmentIds) {
    if (
      runtimeEnvironmentSupportsTerminalParking(previousStatuses?.get(environmentId)) ===
      runtimeEnvironmentSupportsTerminalParking(statuses.get(environmentId))
    ) {
      continue
    }
    for (const id of capturedTerminalWorkspacesForEnvironmentIds([environmentId])) {
      dirty.add(id)
    }
    for (const tabId of tabIdsOfEnvironment(environmentId)) {
      const owner = owners.get(tabId)
      if (owner) {
        dirty.add(owner)
      }
    }
  }
}

/** Accepted source ownership makes retirement synchronous without starting watchers inside a store write. */
export function acceptTerminalParkingInputs(
  state: AppState,
  statuses: RuntimeStatuses
): ReadonlySet<string> {
  const inputsUnchanged = accepted !== null && sameTerminalParkingInputs(accepted, state)
  if (inputsUnchanged && acceptedStatuses === statuses) {
    return new Set()
  }
  const previous = accepted
  const dirty = new Set<string>()
  const changedTabs = new Set<string>()
  markTabBucketChanges(previous, state, dirty, changedTabs)
  const owners = getTerminalTabOwners(state.tabsByWorktree)
  markWorkspaceFieldChanges(previous, state, dirty)
  markUnifiedTabChanges(previous, state, dirty)
  collectTabFieldChanges(previous, state, changedTabs)
  markSleepingAgentChanges(previous, state, dirty, changedTabs)
  for (const tabId of changedTabs) {
    // Changed buckets cover removed owners; surviving duplicate owners may also lose authority.
    for (const id of getTerminalTabOwnerWorktreeIds(state.tabsByWorktree, tabId)) {
      dirty.add(id)
    }
    replacePtyMembership(state, tabId)
  }
  markRuntimeSupportChanges(acceptedStatuses, statuses, owners, dirty)
  if (
    previous &&
    previous.settings?.terminalSshViewParking !== state.settings?.terminalSshViewParking
  ) {
    for (const worktreeId of resyncTerminalParkingWorkspaceIds(state.tabsByWorktree)) {
      dirty.add(worktreeId)
    }
  }
  if (!inputsUnchanged) {
    accepted = captureTerminalParkingInputs(state)
  }
  acceptedStatuses = statuses
  return dirty
}

export function publishAcceptedTerminalParkingInputs(worktreeIds: ReadonlySet<string>): void {
  for (const worktreeId of worktreeIds) {
    for (const tabId of new Set([
      ...capturedPanesByTabId.workspaceTabIds(worktreeId),
      ...parkedWatchersByTabId.workspaceTabIds(worktreeId)
    ])) {
      if (
        accepted &&
        getTerminalTabOwnerWorktreeId(accepted.tabsByWorktree, tabId) !== worktreeId
      ) {
        retireParkedTerminalTab(tabId)
      }
    }
    if (accepted && !(worktreeId in accepted.tabsByWorktree)) {
      retireTerminalParkingInputs(worktreeId)
    } else {
      invalidateTerminalParkingInputs(worktreeId)
    }
  }
}

export function invalidateTerminalParkingPtyInputs(ptyIds?: Iterable<string>): void {
  if (!accepted) {
    return
  }
  const dirty = new Set<string>()
  if (ptyIds === undefined) {
    for (const worktreeId of resyncTerminalParkingWorkspaceIds(accepted.tabsByWorktree)) {
      dirty.add(worktreeId)
    }
  } else {
    const changedPtyIds = [...ptyIds]
    for (const id of capturedTerminalWorkspacesForPtyIds(changedPtyIds)) {
      dirty.add(id)
    }
    for (const ptyId of changedPtyIds) {
      for (const tabId of tabIdsOfPty(ptyId)) {
        const worktreeId = getTerminalTabOwnerWorktreeId(accepted.tabsByWorktree, tabId)
        if (worktreeId) {
          dirty.add(worktreeId)
        }
      }
    }
  }
  publishAcceptedTerminalParkingInputs(dirty)
}
