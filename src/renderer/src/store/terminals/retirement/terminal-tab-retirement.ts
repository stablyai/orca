import {
  isRemoteRuntimePtyId,
  parseRemoteRuntimePtyId
} from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AppState } from '../../types'
import type { WorktreeRuntimeOwnerState } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import {
  resolveTerminalHostOwnership,
  resolveTerminalPtyOwner,
  type TerminalHostOwnership
} from '@/lib/workspace/ownership/terminal-worktree-route'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../shared/workspace/identity/floating-workspace-id'
import { isEphemeralSetupTerminalWorktreeId } from '../../../../../shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { locateTerminalTab } from '../ownership/terminal-tab-location'

export type TerminalTabCloseReason = 'user' | 'cleanup' | 'pty-exit'

export type TerminalTabRetirementState = WorktreeRuntimeOwnerState &
  Pick<
    AppState,
    | 'tabsByWorktree'
    | 'unifiedTabsByWorktree'
    | 'ptyIdsByTabId'
    | 'terminalLayoutsByTabId'
    | 'lastKnownRelayPtyIdByTabId'
    | 'deferredSshSessionIdsByTabId'
    | 'pendingReconnectPtyIdByTabId'
  >

export type TerminalTabRetirementPlan = {
  tabId: string
  worktreeId: string | null
  ptyIds: string[]
  localOrSshPtyIds: string[]
  runtimeTerminals: {
    ptyId: string
    environmentId: string | null
    handle: string
  }[]
  cleanupOnlyPtyIds: string[]
  sharedPtyIds: string[]
  allowedLegacyRelayHost?: ExecutionHostId
  unroutablePtyIds: string[]
}

function appendPtyId(ids: Set<string>, ptyId: string | null | undefined): void {
  if (ptyId) {
    ids.add(ptyId)
  }
}

export function getTerminalPtyOwnershipIdentity(
  state: TerminalTabRetirementState,
  ptyId: string,
  worktreeId: string | null
): string {
  const remote = parseRemoteRuntimePtyId(ptyId)
  if (!remote?.handle) {
    return `pty:${ptyId}`
  }
  const scopedEnvironmentId = remote.environmentId?.trim()
  if (scopedEnvironmentId) {
    return JSON.stringify(['runtime', scopedEnvironmentId, remote.handle])
  }
  // Resolve legacy/scoped PTY aliases on the owner used by spawn/close so identity and retirement agree.
  const owner = resolveTerminalPtyOwner(state, worktreeId, 'spawn')
  // Why: a twin's legacy id can't be pinned to either host, so it matches only its own exact id.
  if (owner.kind === 'ambiguous') {
    return `pty:${ptyId}`
  }
  const environmentId = owner.kind === 'runtime' ? owner.environmentId : ''
  return JSON.stringify(['runtime', environmentId, remote.handle])
}

export function collectPtyIdsForTab(
  state: TerminalTabRetirementState,
  tabId: string,
  rowPtyId: string | null | undefined
): string[] {
  const ids = new Set<string>()
  for (const ptyId of state.ptyIdsByTabId[tabId] ?? []) {
    appendPtyId(ids, ptyId)
  }
  appendPtyId(ids, rowPtyId)
  for (const ptyId of Object.values(state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {})) {
    appendPtyId(ids, ptyId)
  }
  appendPtyId(ids, state.lastKnownRelayPtyIdByTabId[tabId])
  appendPtyId(ids, state.deferredSshSessionIdsByTabId[tabId])
  appendPtyId(ids, state.pendingReconnectPtyIdByTabId[tabId])
  return [...ids]
}

function collectLiveTerminalTabs(
  state: TerminalTabRetirementState
): Map<string, { worktreeId: string; rowPtyId: string | null }> {
  const liveTabs = new Map<string, { worktreeId: string; rowPtyId: string | null }>()
  for (const [worktreeId, tabs] of Object.entries(state.tabsByWorktree)) {
    for (const tab of tabs) {
      liveTabs.set(tab.id, { worktreeId, rowPtyId: tab.ptyId })
    }
  }
  for (const [worktreeId, tabs] of Object.entries(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (tab.contentType === 'terminal' && !liveTabs.has(tab.entityId)) {
        liveTabs.set(tab.entityId, { worktreeId, rowPtyId: null })
      }
    }
  }
  return liveTabs
}

function hasOwnerOutsideTargets(
  ownerTabIds: ReadonlySet<string> | undefined,
  targetIds: ReadonlySet<string>
): boolean {
  for (const ownerTabId of ownerTabIds ?? []) {
    if (!targetIds.has(ownerTabId)) {
      return true
    }
  }
  return false
}

/** Worktree-id shape for diagnostics; raw ids embed absolute paths and must not be logged. */
export function classifyTerminalRetirementWorktree(
  worktreeId: string | null
): 'floating' | 'ephemeral-setup' | 'folder-workspace' | 'worktree' | 'absent' {
  if (!worktreeId) {
    return 'absent'
  }
  if (worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return 'floating'
  }
  if (isEphemeralSetupTerminalWorktreeId(worktreeId)) {
    return 'ephemeral-setup'
  }
  return parseWorkspaceKey(worktreeId)?.type === 'folder' ? 'folder-workspace' : 'worktree'
}

export function isTerminalTabPresent(
  state: Pick<AppState, 'tabsByWorktree'>,
  tabId: string
): boolean {
  return locateTerminalTab(state.tabsByWorktree, tabId) !== null
}

export function hasTerminalPtyOwnerOutsidePane(
  state: TerminalTabRetirementState,
  identity: string,
  tabId: string,
  excludedLeafId?: string
): boolean {
  for (const [ownerTabId, owner] of collectLiveTerminalTabs(state)) {
    const ids =
      ownerTabId === tabId
        ? Object.entries(state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId ?? {})
            .filter(([leafId]) => leafId !== excludedLeafId)
            .map(([, ptyId]) => ptyId)
        : collectPtyIdsForTab(state, ownerTabId, owner.rowPtyId)
    if (
      ids.some(
        (ptyId) => getTerminalPtyOwnershipIdentity(state, ptyId, owner.worktreeId) === identity
      )
    ) {
      return true
    }
  }
  return false
}

export function classifyTerminalRetirementPtyForWorktree(
  state: TerminalTabRetirementState,
  ptyId: string,
  worktreeId: string | null,
  ownershipCache?: Map<string, TerminalHostOwnership>
):
  | { kind: 'local-or-ssh'; ptyId: string }
  | { kind: 'runtime'; terminal: TerminalTabRetirementPlan['runtimeTerminals'][number] }
  | { kind: 'unroutable'; ptyId: string } {
  const remote = parseRemoteRuntimePtyId(ptyId)
  if (remote) {
    return remote.handle
      ? {
          kind: 'runtime',
          terminal: {
            ptyId,
            environmentId: remote.environmentId?.trim() || null,
            handle: remote.handle
          }
        }
      : { kind: 'unroutable', ptyId }
  }
  if (isRemoteRuntimePtyId(ptyId)) {
    return { kind: 'unroutable', ptyId }
  }
  const cacheKey = worktreeId ?? ''
  let providerOwnership = ownershipCache?.get(cacheKey)
  if (!providerOwnership) {
    providerOwnership = resolveTerminalHostOwnership(state, worktreeId, 'teardown')
    ownershipCache?.set(cacheKey, providerOwnership)
  }
  // Why: HUB-native wake hints are not paired-client PTY ids; wait for pane resolution instead of killing the same-looking local id.
  return providerOwnership.kind === 'local-or-ssh'
    ? { kind: 'local-or-ssh', ptyId }
    : { kind: 'unroutable', ptyId }
}

export function buildTerminalPtyOwnershipMaps(state: TerminalTabRetirementState) {
  const liveTabs = collectLiveTerminalTabs(state)
  const ptyIdsByLiveTab = new Map<string, string[]>()
  const ownerTabIdsByIdentity = new Map<string, Set<string>>()
  // Why: bulk/multi-pane close must not rebuild the live-owner index per tab or leaf.
  for (const [tabId, owner] of liveTabs) {
    const ptyIds = collectPtyIdsForTab(state, tabId, owner.rowPtyId)
    ptyIdsByLiveTab.set(tabId, ptyIds)
    for (const ptyId of ptyIds) {
      const identity = getTerminalPtyOwnershipIdentity(state, ptyId, owner.worktreeId)
      const owners = ownerTabIdsByIdentity.get(identity) ?? new Set<string>()
      owners.add(tabId)
      ownerTabIdsByIdentity.set(identity, owners)
    }
  }
  return { liveTabs, ptyIdsByLiveTab, ownerTabIdsByIdentity }
}

export function buildTerminalTabRetirementPlan(
  state: TerminalTabRetirementState,
  tabId: string
): TerminalTabRetirementPlan {
  return buildTerminalTabRetirementPlans(state, [tabId]).get(tabId)!
}

export function buildTerminalTabRetirementPlans(
  state: TerminalTabRetirementState,
  tabIds: readonly string[]
): Map<string, TerminalTabRetirementPlan> {
  const targetIds = [...new Set(tabIds)]
  const targetIdSet = new Set(targetIds)
  const { liveTabs, ptyIdsByLiveTab, ownerTabIdsByIdentity } = buildTerminalPtyOwnershipMaps(state)
  const ownershipCache = new Map<string, TerminalHostOwnership>()

  const plans = new Map<string, TerminalTabRetirementPlan>()
  const scheduledPtyOwners = new Set<string>()
  for (const tabId of targetIds) {
    const owner = liveTabs.get(tabId)
    const worktreeId = owner?.worktreeId ?? null
    const ptyIds =
      ptyIdsByLiveTab.get(tabId) ?? collectPtyIdsForTab(state, tabId, owner?.rowPtyId ?? null)
    const sharedPtyIds: string[] = []
    const localOrSshPtyIds: string[] = []
    const runtimeTerminals: TerminalTabRetirementPlan['runtimeTerminals'] = []
    const cleanupOnlyPtyIds: string[] = []
    const unroutablePtyIds: string[] = []

    for (const ptyId of ptyIds) {
      const ownerIdentity = getTerminalPtyOwnershipIdentity(state, ptyId, worktreeId)
      const ownerTabIds = ownerTabIdsByIdentity.get(ownerIdentity)
      if (hasOwnerOutsideTargets(ownerTabIds, targetIdSet)) {
        sharedPtyIds.push(ptyId)
        continue
      }
      if (scheduledPtyOwners.has(ownerIdentity)) {
        // Why: another closing tab already owns provider teardown, but this
        // tab can still hold alias-keyed snapshots that must be discarded.
        cleanupOnlyPtyIds.push(ptyId)
        continue
      }
      scheduledPtyOwners.add(ownerIdentity)
      const classified = classifyTerminalRetirementPtyForWorktree(
        state,
        ptyId,
        worktreeId,
        ownershipCache
      )
      if (classified.kind === 'runtime') {
        runtimeTerminals.push(classified.terminal)
      } else if (classified.kind === 'local-or-ssh') {
        localOrSshPtyIds.push(classified.ptyId)
      } else {
        unroutablePtyIds.push(classified.ptyId)
      }
    }

    plans.set(tabId, {
      tabId,
      worktreeId,
      ptyIds,
      localOrSshPtyIds,
      runtimeTerminals,
      cleanupOnlyPtyIds,
      sharedPtyIds,
      unroutablePtyIds
    })
  }
  return plans
}

export function removeSleepingAgentSessionsForTab(
  records: Record<string, SleepingAgentSessionRecord>,
  tabId: string
): Record<string, SleepingAgentSessionRecord> {
  let next = records
  for (const [paneKey, record] of Object.entries(records)) {
    if (!paneKey.startsWith(`${tabId}:`) && record.tabId !== tabId) {
      continue
    }
    if (next === records) {
      next = { ...records }
    }
    delete next[paneKey]
  }
  return next
}
