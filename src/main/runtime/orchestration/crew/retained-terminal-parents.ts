import type { AgentStatusOrchestrationContext } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { RuntimeAgentOrchestrationDependencies } from './runtime-agent-orchestration-projection'
import { ptyInList } from '../../terminal/records/runtime-terminal-state-records'

type Contexts = Record<string, AgentStatusOrchestrationContext>

// Keep the window graph's parent edge without extending dispatch freshness or mailbox authority.
export function addRetainedTerminalParents(
  source: RuntimeAgentOrchestrationDependencies,
  contexts: Contexts | undefined
): Contexts | undefined {
  const db = source.getDb()
  let result = contexts
  if (db?.db) {
    const deps = source.openReadDependencies?.() ?? source
    for (const { activity, binding } of deps.getAgentStatusSnapshot()) {
      if (
        binding.kind === 'unresolved' ||
        activity.restoredUnconfirmed ||
        activity.providerSessionOnly
      ) {
        continue
      }
      const { paneKey: pane, terminalHandle: handle, processIncarnation } = binding
      if (
        !pane ||
        pane !== activity.paneKey ||
        result?.[pane] ||
        !activity.worktreeId ||
        !ptyInList({ worktreeId: activity.worktreeId }, 'host')
      ) {
        continue
      }
      const resource = db.getWorkerTerminalResourceByProcessIncarnation(processIncarnation)
      if (
        !resource ||
        (binding.kind === 'worker' && binding.dispatchId !== resource.owner_dispatch_id) ||
        resource.pane_key !== pane ||
        resource.worktree_id !== activity.worktreeId ||
        resource.auto_release_at ||
        !(
          (resource.ownership_state === 'external' &&
            resource.release_state === 'not_requested' &&
            resource.retained_reason === 'external_terminal') ||
          (['owned', 'external'].includes(resource.ownership_state) &&
            resource.release_state === 'retained' &&
            resource.retained_reason === 'user_requested')
        )
      ) {
        continue
      }
      if (resource.terminal_handle !== handle || deps.getHandleForPaneKey(pane) !== handle) {
        continue
      }
      const dispatch = db.getLatestDispatchForTerminal(handle)
      if (
        !dispatch ||
        dispatch.id !== resource.owner_dispatch_id ||
        dispatch.assignee_pane_key !== pane ||
        dispatch.assignee_handle !== handle ||
        dispatch.process_incarnation !== resource.process_incarnation ||
        dispatch.creator_dispatch_id ||
        !dispatch.completed_at ||
        (dispatch.status !== 'completed' && dispatch.status !== 'failed') ||
        dispatch.termination_reason
      ) {
        continue
      }
      const child = deps.getDispatchAuthority(handle)
      if (
        child?.paneKey !== pane ||
        !child.ptyId ||
        child.worktreeId !== resource.worktree_id ||
        child.processIncarnation !== dispatch.process_incarnation
      ) {
        continue
      }
      const run = db.getRun(dispatch.run_id)
      const parent = run?.coordinator_pane_key
      const lead = run?.coordinator_handle
      if (
        !parent ||
        !lead ||
        run.legacy !== 0 ||
        parent === pane ||
        lead === handle ||
        deps.getHandleForPaneKey(parent) !== lead
      ) {
        continue
      }
      const task = db.getTask(dispatch.task_id, run.id)
      const coordinator = deps.getDispatchAuthority(lead)
      if (
        !task ||
        task.run_id !== run.id ||
        task.created_by_run_generation !== run.consumer_generation ||
        task.created_by_terminal_handle !== lead ||
        task.created_by_pane_key !== parent ||
        !task.created_by_process_incarnation ||
        coordinator?.paneKey !== parent ||
        !coordinator.ptyId ||
        coordinator.processIncarnation !== task.created_by_process_incarnation ||
        coordinator.worktreeId !== child.worktreeId
      ) {
        continue
      }
      if (!result || result === contexts) {
        result = { ...contexts }
      }
      result[pane] = {
        taskId: dispatch.task_id,
        dispatchId: dispatch.id,
        dispatchStatus: dispatch.status,
        parentPaneKey: parent
      }
    }
  }
  return result
}
