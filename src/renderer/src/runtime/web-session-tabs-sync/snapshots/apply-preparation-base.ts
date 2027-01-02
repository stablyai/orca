import { carryBrowserInitializationReceipt } from '../tab-projection/browser-initialization-presentation'
import { collectUnhydratedMirroredTabRetractions } from '../agent-status/mirrored-status-tab-retractions'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalTab } from '#shared/workspace-layout/terminal-tab-types'
import type {
  WebSessionTabsBatchContext,
  WebSessionTabsSnapshotApplyOptions,
  WebSessionTabsSyncState
} from '../state'
import {
  reconcileWebSessionCloseIntents,
  isWebSessionCloseIntentPending
} from '../closing/web-session-close-intent'
import {
  peekWebSessionFocusIntent,
  clearWebSessionFocusIntent
} from '../navigation/web-session-focus-intent'
import {
  resolveWebAgentSessionHandoff,
  isWebAgentSessionHandoffPostCreateSnapshotConfirmed,
  clearWebAgentSessionHandoff
} from '../../hosted-terminals/creation/agent-launch/web-agent-session-handoff'
import { toRemoteRuntimePtyId } from '#shared/remote-runtime/remote-runtime-pty-id'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import {
  isReadyTerminalTab,
  isTerminalSurfaceTab,
  isMirroredTerminalSurfaceId,
  shouldReplaceTerminalTab
} from '../tab-projection/terminal-surfaces'
import { buildMirroredTerminalTabs } from '../tab-projection/terminal-build'
import {
  collectHostRetiredTerminals,
  isTerminalRowRetiredByHost
} from '../tab-projection/host-retired-terminal-rows'
import { LOCAL_STRUCTURED_SESSION_OWNER } from '../../native-chat/local-sessions/local-structured-session-owner'
import { wslMovedLocalChatIds } from '@/runtime/workspace-layout/server/wsl-moved-host-chat-copies'
import { hostSnapshotAffirmsWorktreeContents } from '#shared/remote-runtime/session-graph/host-session-snapshot-authority'
import { resolveNavigationIntentTab } from './navigation-intent-tab'
import { logHostTerminalTabsShrunk } from '../tab-projection/host-terminal-tab-drop-log'

/** The host's list minus tabs the user just closed here, and minus chats a moved project now owns locally. */
function withoutTabsBeingClosed(
  state: WebSessionTabsSyncState,
  rawSnapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string,
  now: number
): RuntimeMobileSessionTabsResult {
  const snapshotHostTabId = (tab: RuntimeMobileSessionTabsResult['tabs'][number]): string =>
    tab.type === 'terminal' ? tab.parentTabId : tab.id
  reconcileWebSessionCloseIntents(
    { environmentId },
    worktreeId,
    new Set(rawSnapshot.tabs.map((tab) => snapshotHostTabId(tab)))
  )
  const localChatIds =
    environmentId === LOCAL_STRUCTURED_SESSION_OWNER
      ? undefined
      : wslMovedLocalChatIds(state.wslMovedProjects)
  const isLeftOut = (tab: RuntimeMobileSessionTabsResult['tabs'][number]): boolean =>
    (tab.type === 'agent-session' && localChatIds?.has(tab.sessionId) === true) ||
    isWebSessionCloseIntentPending({ environmentId }, worktreeId, snapshotHostTabId(tab), now)
  const snapshot = rawSnapshot.tabs.some(isLeftOut)
    ? { ...rawSnapshot, tabs: rawSnapshot.tabs.filter((tab) => !isLeftOut(tab)) }
    : rawSnapshot
  carryBrowserInitializationReceipt(rawSnapshot, snapshot)
  return snapshot
}

/** Terminal tabs this client drew before the host listed them, with the host tab that takes over. */
function collectProvisionalHandoffs(
  currentTerminalTabs: readonly TerminalTab[],
  nextHostTerminalTabIds: ReadonlySet<string>,
  environmentId: string,
  worktreeId: string
): Map<string, string> {
  const hostTabIdByProvisionalId = new Map<string, string>()
  for (const tab of currentTerminalTabs) {
    if (isMirroredTerminalSurfaceId(tab.id)) {
      continue
    }
    if (nextHostTerminalTabIds.has(tab.id)) {
      hostTabIdByProvisionalId.set(tab.id, tab.id)
      continue
    }
    const handoff = {
      environmentId,
      worktreeId,
      provisionalTabId: tab.id
    }
    const hostTabId = resolveWebAgentSessionHandoff(handoff)
    if (
      hostTabId !== null &&
      (nextHostTerminalTabIds.has(hostTabId) ||
        isWebAgentSessionHandoffPostCreateSnapshotConfirmed(handoff))
    ) {
      hostTabIdByProvisionalId.set(tab.id, hostTabId)
    }
  }
  return hostTabIdByProvisionalId
}

export function prepareWebSessionTabsSnapshotBase(
  state: WebSessionTabsSyncState,
  rawSnapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string,
  now: number,
  batchContext: WebSessionTabsBatchContext | undefined,
  options: WebSessionTabsSnapshotApplyOptions | undefined
) {
  const snapshot = withoutTabsBeingClosed(state, rawSnapshot, environmentId, worktreeId, now)
  // Why: only a caller-recorded create intent may focus its arriving tab; unsolicited server-active must not steal focus (#5435).
  const focusIntent = peekWebSessionFocusIntent({ environmentId }, worktreeId)
  const { matchingFocusIntentTab, callerFocusIntentTab, navigationIntentTab } =
    resolveNavigationIntentTab(state, snapshot, worktreeId, focusIntent)
  const honorSnapshotActiveFocus = navigationIntentTab !== null
  if (matchingFocusIntentTab && !options?.preserveFocusIntent) {
    clearWebSessionFocusIntent({ environmentId }, worktreeId)
  }
  const currentTerminalTabs = state.tabsByWorktree[worktreeId] ?? []
  const existingTerminalById = new Map(currentTerminalTabs.map((tab) => [tab.id, tab]))
  const reconcilesNonAgentTabs = options?.contentScope !== 'agent-session'
  const reconcilesTerminals = reconcilesNonAgentTabs && options?.contentScope !== 'browser'
  const terminalSurfaceTabs = reconcilesTerminals ? snapshot.tabs.filter(isTerminalSurfaceTab) : []
  const readyTerminalTabs = terminalSurfaceTabs.filter(isReadyTerminalTab)
  const nextRemotePtyIds = new Set(
    readyTerminalTabs.map((tab) => toRemoteRuntimePtyId(tab.terminal, environmentId))
  )
  const nextMirroredTerminalIds = new Set(
    terminalSurfaceTabs.map((tab) => toWebTerminalSurfaceTabId(tab.parentTabId))
  )
  const nextHostTerminalTabIds = new Set(terminalSurfaceTabs.map((tab) => tab.parentTabId))
  const provisionalHandoffHostTabIds = collectProvisionalHandoffs(
    currentTerminalTabs,
    nextHostTerminalTabIds,
    environmentId,
    worktreeId
  )
  const exactProvisionalHandoffs = new Set(provisionalHandoffHostTabIds.keys())
  const hostRetiredTerminals = collectHostRetiredTerminals(snapshot, environmentId)
  const retainedTerminalTabs = reconcilesTerminals
    ? currentTerminalTabs.filter(
        (tab) =>
          !shouldReplaceTerminalTab(
            state,
            tab,
            environmentId,
            nextRemotePtyIds,
            nextMirroredTerminalIds,
            exactProvisionalHandoffs,
            state.terminalLayoutsByTabId[tab.id]?.ptyIdsByLeafId
          ) &&
          !isTerminalRowRetiredByHost(
            tab,
            state.terminalLayoutsByTabId[tab.id],
            hostRetiredTerminals
          )
      )
    : currentTerminalTabs
  const mirroredTerminalTabs = buildMirroredTerminalTabs(
    snapshot,
    environmentId,
    existingTerminalById,
    state.terminalLayoutsByTabId,
    state.ptyIdsByTabId,
    retainedTerminalTabs.length,
    now,
    callerFocusIntentTab?.type === 'terminal'
      ? {
          parentTabId: callerFocusIntentTab.parentTabId,
          leafId: callerFocusIntentTab.leafId
        }
      : undefined,
    options?.terminalPtyMode
  )
  const mirroredTerminalTabEntries = mirroredTerminalTabs.map((entry) => entry.tab)
  const retainedTerminalIds = new Set(retainedTerminalTabs.map((tab) => tab.id))
  // Preserve explicit empty rows as closed-last-terminal tombstones (initial-terminal.ts, STA-6173). Missing/empty compare equal, so never-initialized worktrees gain no row; removal/unpublished frames prove no user-empty action and leave none.
  const nextTerminalTabs =
    retainedTerminalTabs.length + mirroredTerminalTabEntries.length > 0
      ? [...retainedTerminalTabs, ...mirroredTerminalTabEntries]
      : isWebSessionTabsWorktreeRemovalFrame(snapshot) ||
          !hostSnapshotAffirmsWorktreeContents(snapshot)
        ? null
        : []
  if (reconcilesTerminals) {
    logHostTerminalTabsShrunk(
      environmentId,
      worktreeId,
      currentTerminalTabs,
      nextTerminalTabs ?? [],
      now
    )
  }
  const mirroredTerminalIds = new Set(mirroredTerminalTabEntries.map((tab) => tab.id))
  const removedTerminalIds = new Set(
    currentTerminalTabs.filter((tab) => !retainedTerminalIds.has(tab.id)).map((tab) => tab.id)
  )
  if (reconcilesTerminals && !isWebSessionTabsWorktreeRemovalFrame(snapshot)) {
    for (const tabId of collectUnhydratedMirroredTabRetractions({
      state,
      environmentId,
      worktreeId,
      nextHostTerminalTabIds,
      currentTerminalIds: new Set(existingTerminalById.keys()),
      batchContext
    })) {
      removedTerminalIds.add(tabId)
    }
  }
  const removedTerminalResourceIds = [...removedTerminalIds].filter(
    (tabId) => !mirroredTerminalIds.has(tabId)
  )
  for (const provisionalTabId of exactProvisionalHandoffs) {
    clearWebAgentSessionHandoff({ environmentId, worktreeId, provisionalTabId })
  }

  return {
    state,
    rawSnapshot,
    snapshot,
    environmentId,
    worktreeId,
    now,
    batchContext,
    options,
    focusIntent,
    matchingFocusIntentTab,
    callerFocusIntentTab,
    navigationIntentTab,
    honorSnapshotActiveFocus,
    currentTerminalTabs,
    existingTerminalById,
    reconcilesNonAgentTabs,
    terminalSurfaceTabs,
    readyTerminalTabs,
    nextRemotePtyIds,
    nextMirroredTerminalIds,
    provisionalHandoffHostTabIds,
    exactProvisionalHandoffs,
    retainedTerminalTabs,
    mirroredTerminalTabs,
    mirroredTerminalTabEntries,
    nextTerminalTabs,
    mirroredTerminalIds,
    removedTerminalIds,
    removedTerminalResourceIds
  }
}
