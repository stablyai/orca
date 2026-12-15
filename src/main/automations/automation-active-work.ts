import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { HarnessRun } from '../../shared/harness/harness-run-types'
import type { WorktreeLineage } from '../../shared/worktree/lineage-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { worktreeIdentityKey } from '../../shared/worktree/id'

/** Deep enough for any real `topo worktree create` chain; also bounds a corrupt lineage loop. */
const MAX_LINEAGE_DEPTH = 32

export type AutomationHarnessRunRef = Pick<HarnessRun, 'id' | 'worktreeId' | 'status'>

type ScopedRun = Pick<AutomationRun, 'automationId' | 'workspaceId' | 'status'>

export type AutomationWorkScopeInput = {
  automationId: string
  runs: readonly ScopedRun[]
  worktreeMeta: Readonly<Record<string, Pick<WorktreeMeta, 'automationProvenance'>>>
  lineage: Readonly<Record<string, Pick<WorktreeLineage, 'parentWorktreeId'>>>
}

export function isActiveAutomationRun(run: Pick<AutomationRun, 'status'>): boolean {
  return run.status === 'pending' || run.status === 'dispatching' || run.status === 'dispatched'
}

export function isLiveHarnessRun(run: Pick<HarnessRun, 'status'>): boolean {
  return run.status === 'running' || run.status === 'waiting'
}

/** Workspaces this automation's runs created or ran in, keyed for comparison. */
function automationRootWorkspaces(input: AutomationWorkScopeInput): Set<string> {
  const roots = new Set<string>()
  for (const run of input.runs) {
    if (run.automationId === input.automationId && run.workspaceId) {
      roots.add(worktreeIdentityKey(run.workspaceId))
    }
  }
  for (const [worktreeId, meta] of Object.entries(input.worktreeMeta)) {
    if (meta.automationProvenance?.automationId === input.automationId) {
      roots.add(worktreeIdentityKey(worktreeId))
    }
  }
  return roots
}

/** Resolves a worktree to the automation workspace it is, or descends from; null when outside the automation. */
export function createAutomationWorkScope(
  input: AutomationWorkScopeInput
): (worktreeId: string) => string | null {
  const roots = automationRootWorkspaces(input)
  const parentByKey = new Map<string, string>()
  for (const [childId, edge] of Object.entries(input.lineage)) {
    parentByKey.set(worktreeIdentityKey(childId), worktreeIdentityKey(edge.parentWorktreeId))
  }
  return (worktreeId) => {
    let key: string | undefined = worktreeIdentityKey(worktreeId)
    for (let depth = 0; key !== undefined && depth < MAX_LINEAGE_DEPTH; depth += 1) {
      if (roots.has(key)) {
        return key
      }
      key = parentByKey.get(key)
    }
    return null
  }
}

/**
 * Live Harness flows in the automation's workspaces (or their descendants), plus active automation
 * runs whose workspace drives none of those flows, so a run and the flow it started count once.
 */
export function countAutomationActiveWork(
  input: AutomationWorkScopeInput & { harnessRuns: readonly AutomationHarnessRunRef[] }
): number {
  const rootOf = createAutomationWorkScope(input)
  const rootsWithFlows = new Set<string>()
  let flows = 0
  for (const run of input.harnessRuns) {
    const root = isLiveHarnessRun(run) ? rootOf(run.worktreeId) : null
    if (root !== null) {
      flows += 1
      rootsWithFlows.add(root)
    }
  }
  const runs = input.runs.filter(
    (run) =>
      run.automationId === input.automationId &&
      isActiveAutomationRun(run) &&
      !(run.workspaceId && rootsWithFlows.has(worktreeIdentityKey(run.workspaceId)))
  ).length
  return flows + runs
}
