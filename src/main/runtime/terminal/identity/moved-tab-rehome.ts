import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  forgetFailedAgentLaunches,
  isAgentLaunchHoldingPane
} from '../../../agent-launch/agent-launch-pane-attachment'
import { listRegisteredPtys, registerPty } from '../../../memory/pty-registry'
import type { MovedTabPane } from '../../../persistence/terminal-topology/command-application/layout-command-commit'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'

type RehomeOwners = {
  records: Pick<TerminalRecords, 'ptysById' | 'paneStarts'>
  registry: Pick<PtyRegistry, 'recordPtyWorktree'>
  orchestration: Pick<
    RuntimeOrchestration,
    'getExistingOrchestrationDb' | 'forgetRestoredAuthority'
  >
  restarts: Pick<PaneRestarts, 'isPaneReplacing'>
}

/** A start names the workspace it was asked for, so its pane moves only once it has settled. */
export function isPaneSettling(
  { records, restarts }: Pick<RehomeOwners, 'records' | 'restarts'>,
  worktreeId: string,
  paneKey: string
): boolean {
  const pane = parsePaneKey(paneKey)
  const status = records.paneStarts.startStatuses.peek(paneKey)?.status
  return (
    status === 'starting' ||
    status === 'resuming' ||
    (pane !== null &&
      (isAgentLaunchHoldingPane(worktreeId, { kind: 'pane', ...pane }) ||
        restarts.isPaneReplacing(worktreeId, pane.tabId, pane.leafId)))
  )
}

/** Every record that names a terminal's workspace follows its tab. Runs inside the layout write, so one failure keeps the rest. */
export function rehomeMovedPanes(
  owners: RehomeOwners,
  panes: readonly MovedTabPane[],
  worktreeId: string,
  worktreeInstanceId?: string | null
): void {
  for (const { paneKey, ptyId } of panes) {
    const attempt = (what: string, run: () => void): void => {
      try {
        run()
      } catch (error) {
        console.warn(`[layout] a moved tab's ${what} kept its old workspace:`, error)
      }
    }
    if (ptyId) {
      attempt('terminal', () => {
        const pty = owners.records.ptysById.get(ptyId)
        if (pty) {
          forgetFailedAgentLaunches(pty.worktreeId, { kind: 'pane', ...parsePaneKey(paneKey)! })
          owners.registry.recordPtyWorktree(ptyId, worktreeId)
          // Its receipt named the old workspace; the next terminal listing issues one for this.
          owners.orchestration.forgetRestoredAuthority(ptyId)
        }
      })
      attempt('process entry', () => {
        const entry = listRegisteredPtys().find((candidate) => candidate.ptyId === ptyId)
        if (entry) {
          registerPty({ ...entry, worktreeId })
        }
      })
    }
    attempt('agent status', () => agentHookServer.refilePane(paneKey, worktreeId))
    attempt('worker record', () =>
      owners.orchestration
        .getExistingOrchestrationDb()
        ?.workerTerminals.refileWorkerTerminalResources({
          paneKey,
          worktreeId,
          ...(worktreeInstanceId !== undefined ? { worktreeInstanceId } : {})
        })
    )
  }
}
