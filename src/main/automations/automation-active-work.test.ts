import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { AutomationWorkspaceProvenance } from '../../shared/worktree/types'
import {
  countAutomationActiveWork,
  createAutomationWorkScope,
  type AutomationHarnessRunRef
} from './automation-active-work'

const RUN_WORKSPACE = 'repo-1::/work/auto-run-1'
const CREATED_WORKSPACE = 'repo-1::/work/auto-run-2'
const CHILD = 'repo-2::/work/child-of-run-1'
const GRANDCHILD = 'repo-2::/work/grandchild'
const UNRELATED = 'repo-1::/work/manual'

function provenance(automationId: string): AutomationWorkspaceProvenance {
  return {
    kind: 'created-by-automation',
    automationId,
    automationNameSnapshot: 'Tickets',
    automationRunId: 'run-2',
    automationRunTitleSnapshot: 'Tickets run',
    createdAt: 1,
    executionTargetType: 'local',
    executionTargetId: 'local',
    projectId: 'repo-1'
  }
}

function run(
  status: AutomationRun['status'],
  workspaceId: string | null,
  automationId = 'auto-1'
): Pick<AutomationRun, 'automationId' | 'workspaceId' | 'status'> {
  return { automationId, workspaceId, status }
}

function flow(worktreeId: string, status: AutomationHarnessRunRef['status'] = 'running') {
  return { id: `flow-${worktreeId}`, worktreeId, status }
}

const scope = {
  automationId: 'auto-1',
  runs: [run('completed', RUN_WORKSPACE)],
  worktreeMeta: {
    [CREATED_WORKSPACE]: { automationProvenance: provenance('auto-1') },
    [UNRELATED]: { automationProvenance: provenance('other-automation') }
  },
  lineage: {
    [CHILD]: { parentWorktreeId: RUN_WORKSPACE },
    [GRANDCHILD]: { parentWorktreeId: CHILD }
  }
}

describe('automation work scope', () => {
  it('maps run workspaces, created workspaces and their descendants to the automation root', () => {
    const rootOf = createAutomationWorkScope(scope)
    expect(rootOf(RUN_WORKSPACE)).toBe(RUN_WORKSPACE)
    expect(rootOf(CREATED_WORKSPACE)).toBe(CREATED_WORKSPACE)
    expect(rootOf(GRANDCHILD)).toBe(RUN_WORKSPACE)
    expect(rootOf(UNRELATED)).toBeNull()
  })

  it('stops on a lineage loop instead of spinning', () => {
    const rootOf = createAutomationWorkScope({
      ...scope,
      lineage: { a: { parentWorktreeId: 'b' }, b: { parentWorktreeId: 'a' } }
    })
    expect(rootOf('a')).toBeNull()
  })
})

describe('countAutomationActiveWork', () => {
  it('counts live flows in a descendant worktree and ignores finished or unrelated flows', () => {
    expect(
      countAutomationActiveWork({
        ...scope,
        harnessRuns: [
          flow(GRANDCHILD),
          flow(CREATED_WORKSPACE, 'waiting'),
          flow(RUN_WORKSPACE, 'completed'),
          flow(UNRELATED)
        ]
      })
    ).toBe(2)
  })

  it('counts an active run once when its workspace already drives a flow', () => {
    expect(
      countAutomationActiveWork({
        ...scope,
        runs: [run('dispatched', RUN_WORKSPACE), run('dispatching', null)],
        harnessRuns: [flow(CHILD)]
      })
    ).toBe(2)
  })

  it("ignores other automations' runs", () => {
    expect(
      countAutomationActiveWork({
        ...scope,
        runs: [run('dispatched', UNRELATED, 'other-automation')],
        harnessRuns: []
      })
    ).toBe(0)
  })
})
