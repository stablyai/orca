import { automationRunWorkspaceCandidates } from './automation-run-workspace-match'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { makePaneKey, parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import {
  parseRemoteRuntimePtyId,
  isRemoteRuntimePtyId
} from '#shared/remote-runtime/remote-runtime-pty-id'
import {
  isWebTerminalSurfaceTabId,
  toWebTerminalSurfaceTabId
} from '#shared/workspace-layout/terminal-surface-id'
import type { TerminalLayoutSnapshot } from '#shared/workspace-layout/terminal-tab-types'
import { terminalLayoutContainsLeaf } from '#shared/workspace-session/workspace-session-pane-ownership'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { AutomationAuthorityRef } from '#shared/automations/ownership/automation-owner-ref'
import type { AppState } from '@/store/types'
import { resolveExactWorktreeRoute } from '@/lib/workspace/ownership/worktree-owner-route'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  getAutomationRunViewState,
  type AutomationRunWorkspaceRecord
} from './automation-run-view-state'
import { getRuntimeEnvironmentIdForFolderWorkspace } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import { serverLayoutApplyRoute } from '@/runtime/workspace-layout/server/server-layout-apply-routes'

export type AutomationRunPaneTarget = {
  tabId: string
  paneKey: string
  leafId: string
  /** Null while a hibernated run pane waits for its tab to wake it. */
  ptyId: string | null
}

function getAutomationRunOpenTabId(run: Pick<AutomationRun, 'terminalPaneKey'>): string | null {
  return parsePaneKey(run.terminalPaneKey ?? '')?.tabId ?? null
}

function resolveAutomationRunOpenTarget({
  run,
  terminalTabExists,
  currentLayout,
  livePtyIds
}: {
  run: AutomationRunWorkspaceRecord
  terminalTabExists: boolean
  currentLayout: TerminalLayoutSnapshot | null | undefined
  livePtyIds: readonly string[]
}): AutomationRunPaneTarget | null {
  const parsed = parsePaneKey(run.terminalPaneKey ?? '')
  if (!terminalTabExists || !parsed || !currentLayout?.root) {
    return null
  }
  if (!terminalLayoutContainsLeaf(currentLayout.root, parsed.leafId)) {
    return null
  }
  const layoutPtyId = currentLayout.ptyIdsByLeafId?.[parsed.leafId]
  if (!run.terminalPtyId) {
    // Why: a slept run pane keeps its key but drops its PTY id; the pane, not a process, is the target.
    return {
      tabId: parsed.tabId,
      paneKey: run.terminalPaneKey!,
      leafId: parsed.leafId,
      ptyId: layoutPtyId && livePtyIds.includes(layoutPtyId) ? layoutPtyId : null
    }
  }
  if (!livePtyIds.includes(run.terminalPtyId)) {
    return null
  }
  if (layoutPtyId !== undefined && layoutPtyId !== run.terminalPtyId) {
    return null
  }
  return {
    tabId: parsed.tabId,
    paneKey: run.terminalPaneKey!,
    leafId: parsed.leafId,
    ptyId: run.terminalPtyId
  }
}

type AutomationRunTerminalState = {
  hasTerminalTab: (tabId: string) => boolean
  workspaceTerminalTabIds: () => readonly string[]
  terminalLayoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot | undefined>>
  ptyIdsByTabId: Readonly<Record<string, readonly string[] | undefined>>
}

// A moved pane keeps its leaf and PTY; main resolves it the same way.
function resolveMovedAutomationRunPane(
  sourceTabId: string,
  leafId: string,
  ptyId: string,
  terminals: AutomationRunTerminalState
): AutomationRunPaneTarget | null {
  const matches = terminals.workspaceTerminalTabIds().filter((tabId) => {
    const layout = terminals.terminalLayoutsByTabId[tabId]
    return (
      tabId !== sourceTabId &&
      layout?.ptyIdsByLeafId?.[leafId] === ptyId &&
      (terminals.ptyIdsByTabId[tabId] ?? []).includes(ptyId) &&
      terminalLayoutContainsLeaf(layout.root, leafId) &&
      terminals.hasTerminalTab(tabId)
    )
  })
  if (matches.length !== 1) {
    return null
  }
  return { tabId: matches[0], paneKey: makePaneKey(matches[0], leafId), leafId, ptyId }
}

// A paired mirror holds the server's terminal handle, so the run's own PTY id cannot name it.
function resolveMovedPairedAutomationRunPane(
  ownerEnvironmentId: string,
  leafId: string,
  terminals: AutomationRunTerminalState
): AutomationRunPaneTarget | null {
  const matches: AutomationRunPaneTarget[] = []
  for (const tabId of terminals.workspaceTerminalTabIds()) {
    const layout = terminals.terminalLayoutsByTabId[tabId]
    const ptyId = layout?.ptyIdsByLeafId?.[leafId]
    if (
      !layout?.root ||
      !ptyId ||
      !terminalLayoutContainsLeaf(layout.root, leafId) ||
      parseRemoteRuntimePtyId(ptyId)?.environmentId !== ownerEnvironmentId ||
      !(terminals.ptyIdsByTabId[tabId] ?? []).includes(ptyId) ||
      !terminals.hasTerminalTab(tabId)
    ) {
      continue
    }
    matches.push({ tabId, paneKey: makePaneKey(tabId, leafId), leafId, ptyId })
  }
  return matches.length === 1 ? matches[0] : null
}

/** True only when the server's own layout binds the run's leaf to another PTY, in any terminal tab; missing layout data (an older server, an unloaded workspace) proves nothing. */
function isServerPaneRebound(
  environmentId: string,
  worktreeId: string,
  leafId: string,
  terminalPtyId: string
): boolean {
  const serverPtyId = serverLayoutApplyRoute(environmentId, worktreeId)
    ?.serverLayout?.()
    ?.tabs.filter((tab) => tab.kind === 'terminal')
    .flatMap((tab) => tab.terminal?.panes ?? [])
    .find((candidate) => candidate.leafId === leafId)?.ptyId
  return serverPtyId !== undefined && serverPtyId !== terminalPtyId
}

/** Paired runs name server tab/pane/PTY identities, but local mirrors hold server terminal handles: compare the PTY in the server's own layout, then require a mirrored PTY from that server. */
function resolveAutomationRunTerminalTarget(
  run: AutomationRunWorkspaceRecord,
  terminals: AutomationRunTerminalState,
  worktreeId: string,
  ownerEnvironmentId: string | null
): AutomationRunPaneTarget | 'rebound' | null {
  const tabId = getAutomationRunOpenTabId(run)
  if (!tabId) {
    return null
  }
  const local = resolveAutomationRunOpenTarget({
    run,
    terminalTabExists: terminals.hasTerminalTab(tabId),
    currentLayout: terminals.terminalLayoutsByTabId[tabId],
    livePtyIds: terminals.ptyIdsByTabId[tabId] ?? []
  })
  const parsed = parsePaneKey(run.terminalPaneKey ?? '')
  if (!local && !ownerEnvironmentId && parsed && run.terminalPtyId) {
    return resolveMovedAutomationRunPane(tabId, parsed.leafId, run.terminalPtyId, terminals)
  }
  if (local || !ownerEnvironmentId || !parsed || isWebTerminalSurfaceTabId(tabId)) {
    return local
  }
  if (
    run.terminalPtyId &&
    isServerPaneRebound(ownerEnvironmentId, worktreeId, parsed.leafId, run.terminalPtyId)
  ) {
    return 'rebound'
  }
  const mirroredTabId = toWebTerminalSurfaceTabId(tabId)
  const layout = terminals.terminalLayoutsByTabId[mirroredTabId]
  const mirroredPtyId = layout?.ptyIdsByLeafId?.[parsed.leafId]
  // Why a live PTY only: a slept run's pane is asked of the server, which knows if it still exists.
  if (
    !run.terminalPtyId ||
    !terminals.hasTerminalTab(mirroredTabId) ||
    !layout?.root ||
    !mirroredPtyId ||
    !terminalLayoutContainsLeaf(layout.root, parsed.leafId) ||
    parseRemoteRuntimePtyId(mirroredPtyId)?.environmentId !== ownerEnvironmentId ||
    !(terminals.ptyIdsByTabId[mirroredTabId] ?? []).includes(mirroredPtyId)
  ) {
    return run.terminalPtyId
      ? resolveMovedPairedAutomationRunPane(ownerEnvironmentId, parsed.leafId, terminals)
      : null
  }
  return {
    tabId: mirroredTabId,
    paneKey: makePaneKey(mirroredTabId, parsed.leafId),
    leafId: parsed.leafId,
    ptyId: mirroredPtyId
  }
}

function recordedServerPane(run: AutomationRunWorkspaceRecord, environmentId: string | null) {
  const pane = parsePaneKey(run.terminalPaneKey ?? '')
  return environmentId && run.workspaceId && pane && run.terminalPtyId
    ? { environmentId, worktreeId: run.workspaceId, pane, terminalPtyId: run.terminalPtyId }
    : null
}

/** Historical physical ownership comes from the acquired namespace and recorded pane, never today's definition. */
export function resolveAutomationRunTarget(
  state: Pick<
    AppState,
    | 'repos'
    | 'worktreesByRepo'
    | 'folderWorkspaces'
    | 'unifiedTabsByWorktree'
    | 'tabsByWorktree'
    | 'terminalLayoutsByTabId'
    | 'ptyIdsByTabId'
    | 'runtimeEnvironments'
    | 'projectGroups'
    | 'settings'
  >,
  run: AutomationRunWorkspaceRecord,
  authority: AutomationAuthorityRef | null
) {
  const environmentId = authority?.kind === 'runtime' ? authority.environmentId : null
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  const fresh =
    authority?.kind !== 'runtime' ||
    (environment &&
      (environment.pairingRevision ?? environment.createdAt) === authority.pairingRevision)
  const contextHost =
    run.runContext?.hostId === 'local' && environmentId
      ? toRuntimeExecutionHostId(environmentId)
      : parseExecutionHostId(run.runContext?.hostId)?.id
  const folder = parseWorkspaceKey(run.workspaceId ?? '')?.type === 'folder'
  const candidates = fresh
    ? automationRunWorkspaceCandidates(state, run.workspaceId).flatMap((row) => {
        const repos = state.repos.filter((repo) => repo.id === row.repoId)
        const hostId =
          parseExecutionHostId(row.hostId)?.id ??
          (repos.length === 1 ? getRepoExecutionHostId(repos[0]) : null)
        if (!hostId) {
          return []
        }
        const worktree = row.hostId === hostId ? row : { ...row, hostId }
        const scope = parseWorkspaceKey(row.id)
        const route =
          scope?.type === 'folder'
            ? {
                kind: 'resolved' as const,
                route: {
                  executionHostId: hostId,
                  runtimeEnvironmentId: getRuntimeEnvironmentIdForFolderWorkspace(
                    state,
                    scope.folderWorkspaceId,
                    hostId
                  )
                }
              }
            : resolveExactWorktreeRoute(state, worktree)
        if (
          route.kind !== 'resolved' ||
          (environmentId && route.route.runtimeEnvironmentId !== environmentId) ||
          (authority?.kind === 'desktop' && hostId.startsWith('runtime:'))
        ) {
          return []
        }
        const ownerEnvironmentId = route.route.runtimeEnvironmentId
        const tabs = state.unifiedTabsByWorktree[row.id] ?? []
        const resolved = resolveAutomationRunTerminalTarget(
          run,
          {
            hasTerminalTab: (tabId) => {
              const stamped = tabs.filter(
                (tab) => tab.contentType === 'terminal' && tab.entityId === tabId
              )
              const legacy =
                stamped.length === 0 && !ownerEnvironmentId
                  ? (state.tabsByWorktree[row.id] ?? [])
                      .filter((tab) => tab.id === tabId)
                      .map((tab) => ({
                        ...tab,
                        entityId: tab.id,
                        executionHostId: undefined,
                        contentType: 'terminal'
                      }))
                  : []
              return [...stamped, ...legacy].some((tab) => {
                if (
                  tab.contentType !== 'terminal' ||
                  tab.entityId !== tabId ||
                  tab.worktreeId !== row.id ||
                  (tab.executionHostId && tab.executionHostId !== hostId) ||
                  (!tab.executionHostId && !folder && contextHost && contextHost !== hostId)
                ) {
                  return false
                }
                const pane = parsePaneKey(run.terminalPaneKey ?? '')
                const ptyId =
                  (pane
                    ? state.terminalLayoutsByTabId[tabId]?.ptyIdsByLeafId?.[pane.leafId]
                    : null) ?? run.terminalPtyId
                if (ptyId && isRemoteRuntimePtyId(ptyId)) {
                  return (
                    !!ownerEnvironmentId &&
                    parseRemoteRuntimePtyId(ptyId)?.environmentId === ownerEnvironmentId
                  )
                }
                return !ownerEnvironmentId || tab.executionHostId === hostId
              })
            },
            workspaceTerminalTabIds: () => [
              ...new Set([
                ...tabs.filter((tab) => tab.contentType === 'terminal').map((tab) => tab.entityId),
                ...(state.tabsByWorktree[row.id] ?? []).map((tab) => tab.id)
              ])
            ],
            terminalLayoutsByTabId: state.terminalLayoutsByTabId,
            ptyIdsByTabId: state.ptyIdsByTabId
          },
          row.id,
          ownerEnvironmentId
        )
        const paneRebound = resolved === 'rebound'
        const terminalTarget = paneRebound ? null : resolved
        return [{ worktree, ownerEnvironmentId, terminalTarget, paneRebound }]
      })
    : []
  const exact = candidates.filter((candidate) => candidate.terminalTarget)
  const historical = candidates.filter(
    (candidate) => folder || !contextHost || candidate.worktree.hostId === contextHost
  )
  const matches = exact.length ? exact : historical
  const target = matches.length === 1 ? matches[0] : null
  // The serving host can verify its recorded pane before this client's catalogs arrive.
  const recorded = fresh ? recordedServerPane(run, environmentId) : null
  // Why only without an exact match: a duplicate row's rebound pane must not reject the run's real one.
  const paneRebound =
    exact.length === 0 &&
    (target
      ? target.paneRebound
      : candidates.some((candidate) => candidate.paneRebound) ||
        (recorded !== null &&
          isServerPaneRebound(
            recorded.environmentId,
            recorded.worktreeId,
            recorded.pane.leafId,
            recorded.terminalPtyId
          )))
  const ownerOnly = !paneRebound && recorded !== null
  return {
    worktree: target?.worktree ?? null,
    catalogAuthority: fresh ? authority : null,
    ownerEnvironmentId: target?.ownerEnvironmentId ?? (ownerOnly ? environmentId : null),
    expectedPairingRevision: authority?.kind === 'runtime' ? authority.pairingRevision : undefined,
    terminalTarget: target?.terminalTarget ?? null,
    paneRebound,
    viewState: getAutomationRunViewState({
      run,
      workspaceExists: !!target || ownerOnly,
      terminalTargetExists: !!target?.terminalTarget,
      terminalOnPairedServer: !paneRebound && (!!target?.ownerEnvironmentId || ownerOnly)
    })
  }
}
