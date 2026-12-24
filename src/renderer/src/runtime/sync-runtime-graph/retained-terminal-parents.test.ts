import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeTab } from '@/store/terminals/testing/terminal-tab.test-fixture'
import { canonicalOrchestrationForRow } from '../agent-orchestration/visible-agent-orchestration'
import { isCoordinatorOnlyNews } from '../../../../shared/orchestration/workers/dispatched-worker-attention'
import { applyOrchestrationReply } from './orchestration-graph-revision'

it('withdraws retained lineage without ever making a later turn coordinator-only', () => {
  const parent = 'lead:11111111-1111-4111-8111-111111111111'
  const worker = 'worker:22222222-2222-4222-8222-222222222222'
  const worktreeId = 'wt'
  const state = useAppStore.getState
  useAppStore.setState({
    tabsByWorktree: { wt: ['lead', 'worker'].map((id) => makeTab({ id, worktreeId })) },
    ptyIdsByTabId: { lead: ['pty-1'], worker: ['pty-2'] }
  })
  const report = (pane: string, status: 'working' | 'done') =>
    state().setAgentStatus(
      pane,
      { state: status, prompt: 'work', agentType: 'opencode' },
      undefined,
      undefined,
      {
        tabId: pane.split(':')[0],
        worktreeId
      }
    )
  const row = () =>
    state()
      .agentStatusByPaneKey.projection.list(worktreeId)
      .find((r) => r.paneKey === worker)
  const coordinatorOnly = () =>
    isCoordinatorOnlyNews('done', () => canonicalOrchestrationForRow(state(), worker))
  report(parent, 'working')
  report(worker, 'done')
  applyOrchestrationReply(state(), state(), undefined, {
    agentOrchestrationRevision: 1,
    retainedTerminalParents: { [worker]: parent }
  })
  expect(row()?.lineage?.parentPaneKey).toBe(parent)
  report(worker, 'working')
  report(worker, 'done')
  applyOrchestrationReply(state(), state(), 1, { agentOrchestrationRevision: 1 })
  expect(row()?.lineage?.parentPaneKey).toBe(parent)
  expect(state().agentStatusByPaneKey.get(worker)?.orchestration).toBeUndefined()
  expect(coordinatorOnly()).toBe(false)
  applyOrchestrationReply(state(), state(), 1, { agentOrchestrationRevision: 2 })
  expect(row()?.lineage?.depth).toBe(0)
  const completed = {
    taskId: 'new',
    dispatchId: 'new',
    parentPaneKey: parent,
    dispatchStatus: 'completed' as const
  }
  state().setRuntimeAgentOrchestrationByPaneKey({ [worker]: completed })
  expect(coordinatorOnly()).toBe(true)
  state().setRuntimeAgentOrchestrationByPaneKey({})
  expect(state().agentStatusByPaneKey.get(worker)?.orchestration).toEqual(completed)
})
