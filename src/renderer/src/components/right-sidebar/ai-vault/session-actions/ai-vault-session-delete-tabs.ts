import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { closeTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-actions'
import { closeMountedTerminalLeaf } from '@/components/terminal-pane/layout/close/mounted-terminal-leaf-close-registry'
import { detachTerminalLayoutLeaf } from '@/components/terminal-pane/layout/detach/terminal-layout-leaf-detach'
import { captureTerminalPaneNoticeRetirement } from '@/components/terminal-pane/mounting/terminal-pane-notice-retirement'
import { collapseParkedTerminalLeaf } from '@/components/terminal-pane/parking/output-watchers/terminal-parked-pty-watcher'
import {
  capturedPanesByTabId,
  disposeParkedTerminalWatchersForPtyIds
} from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import {
  getTerminalNoticeLifetime,
  retireTerminalNoticeLifetime
} from '@/components/terminal-pane/provider-notices/terminal-notice-lifetime'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { commitTerminalSurfaceClose } from '@/store/terminals/retirement/terminal-surface-close-intent'
import { startTerminalTabProviderRetirement } from '@/store/terminals/retirement/terminal-tab-close-providers'
import {
  buildTerminalTabRetirementPlan,
  getTerminalPtyOwnershipIdentity,
  hasTerminalPtyOwnerOutsidePane
} from '@/store/terminals/retirement/terminal-tab-retirement'
import type { AiVaultDeleteSessionResult } from '../../../../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import type { AiVaultSession } from '../../../../../../shared/ai-vault/contracts/ai-vault-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../../shared/workspace-layout/layout-owner-switch'
import { makePaneKey } from '../../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalLayoutSnapshot } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { collectLayoutLeafIdsInOrder } from '../../../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import type { AiVaultOriginalPaneTarget, OriginalPaneState } from './ai-vault-original-pane'
import { findAllOriginalAiVaultSessionPanes } from './ai-vault-original-pane-tabs'

type OpenTabLookupState = OriginalPaneState & Pick<AppState, 'unifiedTabsByWorktree'>

export type AiVaultSessionOpenTabs = {
  agentSessionTabIds: string[]
  terminalTabIds: string[]
  terminalPanes: AiVaultOriginalPaneTarget[]
}

function collectTabLeafIds(layout: TerminalLayoutSnapshot | undefined): Set<string> {
  return new Set([
    ...(layout?.root ? collectLayoutLeafIdsInOrder(layout.root) : []),
    ...Object.keys(layout?.ptyIdsByLeafId ?? {})
  ])
}

/** Every open tab or split pane that shows this session: its structured chat, sole-pane tabs, or specific split leaves. */
export function findAiVaultSessionOpenTabs(
  state: OpenTabLookupState,
  session: AiVaultSession
): AiVaultSessionOpenTabs {
  const agentSessionTabIds = new Set<string>()
  const structured = session.structuredSession
  if (structured) {
    for (const tab of state.unifiedTabsByWorktree[structured.workspaceId] ?? []) {
      if (tab.contentType === 'agent-session' && tab.entityId === structured.sessionId) {
        agentSessionTabIds.add(tab.id)
      }
    }
  }
  for (const tabs of Object.values(state.unifiedTabsByWorktree)) {
    for (const tab of tabs) {
      if (
        tab.contentType === 'agent-session' &&
        tab.entityId === session.sessionId &&
        (!tab.executionHostId || tab.executionHostId === session.executionHostId)
      ) {
        agentSessionTabIds.add(tab.id)
      }
    }
  }
  // Only a pane that reported this provider session is closed; a prompt match is a guess.
  const matchedPanes = findAllOriginalAiVaultSessionPanes(state, session)
  const panesByTabId = new Map<string, AiVaultOriginalPaneTarget[]>()
  for (const pane of matchedPanes) {
    const existing = panesByTabId.get(pane.tabId)
    if (existing) {
      existing.push(pane)
    } else {
      panesByTabId.set(pane.tabId, [pane])
    }
  }
  const terminalTabIds: string[] = []
  const terminalPanes: AiVaultOriginalPaneTarget[] = []
  for (const [tabId, panes] of panesByTabId) {
    const tabLeafIds = collectTabLeafIds(state.terminalLayoutsByTabId[tabId])
    const matchedLeafIds = new Set(panes.map((pane) => pane.leafId))
    const hasUnrelatedPane = [...tabLeafIds].some((leafId) => !matchedLeafIds.has(leafId))
    if (hasUnrelatedPane) {
      terminalPanes.push(...panes)
    } else {
      terminalTabIds.push(tabId)
    }
  }
  return {
    agentSessionTabIds: [...agentSessionTabIds],
    terminalTabIds,
    terminalPanes
  }
}

function closeUnmountedTerminalSplitPane(pane: AiVaultOriginalPaneTarget): boolean {
  const state = useAppStore.getState()
  const layout = state.terminalLayoutsByTabId[pane.tabId]
  const detached = detachTerminalLayoutLeaf(layout, pane.leafId)
  if (!detached) {
    const tabLeafIds = collectTabLeafIds(layout)
    if (tabLeafIds.size === 1 && tabLeafIds.has(pane.leafId)) {
      closeTerminalTab(pane.tabId, {
        reason: 'user',
        force: true,
        skipRunningProcessConfirm: true
      })
      return true
    }
    return false
  }
  const ptyId = layout?.ptyIdsByLeafId?.[pane.leafId] ?? null
  if (ptyId) {
    const plan = buildTerminalTabRetirementPlan(state, pane.tabId)
    const identity = getTerminalPtyOwnershipIdentity(state, ptyId, plan.worktreeId)
    if (!hasTerminalPtyOwnerOutsidePane(state, identity, pane.tabId, pane.leafId)) {
      const localOrSshPtyId = plan.localOrSshPtyIds.find(
        (candidate) =>
          getTerminalPtyOwnershipIdentity(state, candidate, plan.worktreeId) === identity
      )
      const runtimeTerminal = plan.runtimeTerminals.find(
        (candidate) =>
          getTerminalPtyOwnershipIdentity(state, candidate.ptyId, plan.worktreeId) === identity
      )
      if (localOrSshPtyId || runtimeTerminal) {
        state.suppressPtyExit(ptyId)
        disposeParkedTerminalWatchersForPtyIds([ptyId])
        startTerminalTabProviderRetirement({
          localPtyTeardownOwnedExternally: false,
          remoteCloseOwnedByHost: false,
          retirementPlan: {
            ...plan,
            ptyIds: [ptyId],
            localOrSshPtyIds: localOrSshPtyId ? [localOrSshPtyId] : [],
            runtimeTerminals: runtimeTerminal ? [runtimeTerminal] : [],
            cleanupOnlyPtyIds: [],
            sharedPtyIds: [],
            unroutablePtyIds: []
          },
          state,
          tabId: pane.tabId
        })
      }
    }
    const lifetime = getTerminalNoticeLifetime(ptyId)
    if (lifetime) {
      retireTerminalNoticeLifetime(lifetime)
    }
  }
  const captured = capturedPanesByTabId.get(pane.tabId)
  if (captured) {
    const capturedPane = captured.panes.find((candidate) => candidate.leafId === pane.leafId)
    if (capturedPane?.noticeLifetime) {
      const retireNotice = captureTerminalPaneNoticeRetirement({
        tabId: pane.tabId,
        leafId: pane.leafId,
        worktreeId: captured.worktreeId,
        lifetime: capturedPane.noticeLifetime
      })
      delete capturedPane.noticeLifetime
      retireNotice()
    }
    if (capturedPane) {
      const remainingPanes = captured.panes.filter((candidate) => candidate.leafId !== pane.leafId)
      if (remainingPanes.length > 0) {
        capturedPanesByTabId.set(pane.tabId, {
          worktreeId: captured.worktreeId,
          panes: remainingPanes
        })
      } else {
        capturedPanesByTabId.delete(pane.tabId)
      }
    }
  }
  const sentToLayoutOwner =
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    sendLayoutCommandToOwner(
      pane.worktreeId,
      { type: 'closePane', tabId: pane.tabId, leafId: pane.leafId },
      {
        apply: () => {},
        asToday: () =>
          commitTerminalSurfaceClose(
            pane.worktreeId,
            { kind: 'pane', tabId: pane.tabId, leafId: pane.leafId },
            'user'
          ),
        refused: () => {}
      }
    )
  if (!sentToLayoutOwner) {
    commitTerminalSurfaceClose(
      pane.worktreeId,
      { kind: 'pane', tabId: pane.tabId, leafId: pane.leafId },
      'user'
    )
  }
  const paneKey = makePaneKey(pane.tabId, pane.leafId)
  state.setCacheTimerStartedAt(paneKey, null)
  state.retireAgentPaneAuthority(paneKey)
  collapseParkedTerminalLeaf(pane.tabId, pane.leafId, ptyId ?? undefined)
  if (ptyId) {
    state.clearTabPtyId(pane.tabId, ptyId)
  }
  return true
}

function closeTerminalSplitPane(pane: AiVaultOriginalPaneTarget): boolean {
  if (closeMountedTerminalLeaf(pane.tabId, pane.leafId)) {
    return true
  }
  return closeUnmountedTerminalSplitPane(pane)
}

/** Close every open tab or split pane holding this session (locally and on remote hosts). Returns count closed. */
export function closeAiVaultSessionTabs(session: AiVaultSession): number {
  const state = useAppStore.getState()
  const { agentSessionTabIds, terminalTabIds, terminalPanes } = findAiVaultSessionOpenTabs(
    state,
    session
  )
  for (const tabId of agentSessionTabIds) {
    state.closeUnifiedTab(tabId)
  }
  // Route sole-pane terminal tabs through closeTerminalTab so remote-host PTYs close on their owning host too.
  for (const tabId of terminalTabIds) {
    closeTerminalTab(tabId, {
      reason: 'user',
      force: true,
      skipRunningProcessConfirm: true
    })
  }
  let closedPanes = 0
  for (const pane of terminalPanes) {
    if (closeTerminalSplitPane(pane)) {
      closedPanes += 1
    }
  }
  return agentSessionTabIds.length + terminalTabIds.length + closedPanes
}

const IN_USE_RETRY_DELAY_MS = 500
const IN_USE_RETRY_ATTEMPTS = 10

function defaultWaitForRelease(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, IN_USE_RETRY_DELAY_MS))
}

/** Attempt delete first so failed/unsupported deletes keep live surfaces intact; close matching surfaces on session-in-use or after success. */
export async function executeAiVaultSessionDeleteWithTabClose(args: {
  session: AiVaultSession
  requestDelete: () => Promise<AiVaultDeleteSessionResult>
  closeTabs?: (session: AiVaultSession) => number
  waitForRelease?: () => Promise<void>
  maxRetries?: number
}): Promise<AiVaultDeleteSessionResult> {
  const closeTabs = args.closeTabs ?? closeAiVaultSessionTabs
  const waitForRelease = args.waitForRelease ?? defaultWaitForRelease
  const maxRetries = args.maxRetries ?? IN_USE_RETRY_ATTEMPTS

  let result = await args.requestDelete()
  let closedAny = false
  for (
    let attempt = 0;
    attempt < maxRetries && result.outcome === 'rejected' && result.reason === 'session-in-use';
    attempt++
  ) {
    if (closeTabs(args.session) > 0) {
      closedAny = true
    } else if (!closedAny) {
      // No open Orca surface owns this session, so retrying cannot release an external lock.
      break
    }
    await waitForRelease()
    result = await args.requestDelete()
  }
  if (result.outcome === 'deleted') {
    closeTabs(args.session)
  }
  return result
}
